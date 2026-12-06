---
title: Ansible и порядок настройки
description: Inventory, playbook, роли, переменные, идемпотентность, теги и шаблоны Jinja2.
---

**Ansible** выполняет описанные задачи на узлах по SSH. В проекте он превращает только что созданные ВМ в кластер Kubernetes и затем устанавливает дополнения через API.

:::note[В этой главе]
**Нужно знать:** что такое SSH и пакет в Linux.
**Узнаете:** из чего состоит playbook, что такое роль и идемпотентность, зачем нужны теги и почему последние роли работают на localhost.
:::

## Основные понятия

- **Inventory** — список машин, групп и параметров подключения.
- **Play** — набор задач для выбранной группы машин.
- **Playbook** — файл с одним или несколькими play; здесь это `site.yml`.
- **Task** — отдельное действие с модулем Ansible.
- **Role** — структурированный набор задач, шаблонов, handlers и переменных.
- **Module** — реализация действия, например `dnf`, `copy`, `systemd` или `kubernetes.core.helm`.

Пример упрощённого play:

```yaml
- name: Containerd
  hosts: all
  become: true
  roles:
    - containerd
```

Он означает: выполнить роль `containerd` на всех узлах с повышением привилегий.

## Inventory проекта

Terraform генерирует `ansible/inventory/hosts.ini`:

```ini
[control_plane]
k8s-cp-1 ansible_host=192.168.1.31
k8s-cp-2 ansible_host=192.168.1.32
k8s-cp-3 ansible_host=192.168.1.33

[workers]
k8s-worker-1 ansible_host=192.168.1.41
k8s-worker-2 ansible_host=192.168.1.42

[all:vars]
ansible_user=admkub
ansible_ssh_private_key_file=~/.ssh/id_rsa
```

Группы определяют, куда попадёт каждая роль. `control_plane[0]` — только первый узел группы, `control_plane[1:]` — остальные.

Просмотр без изменений:

```bash
cd ansible
ansible-inventory --graph
ansible all -m ping
```

Пример вывода `ansible-inventory --graph`:

```text
@all:
  |--@control_plane:
  |  |--k8s-cp-1
  |  |--k8s-cp-2
  |  |--k8s-cp-3
  |--@workers:
  |  |--k8s-worker-1
  |  |--k8s-worker-2
```

Пример ответа `ansible all -m ping`:

```text
k8s-cp-1 | SUCCESS => {
    "changed": false,
    "ping": "pong"
}
```

`SUCCESS` и `pong` означают, что SSH и Python на узле работают. Строка `UNREACHABLE` указывает на сеть, ключ или пользователя, а не на Kubernetes.

`ping` здесь — Ansible module, проверяющий SSH и Python, а не сетевой ICMP ping.

## Порядок site.yml

| Шаг | Роль | Где выполняется |
|---|---|---|
| 1 | `common` | все узлы |
| 2 | `containerd` | все узлы |
| 3 | `kubeadm` | все узлы |
| 4 | `kube-vip` | все control-plane |
| 5 | `kubeadm-init` | `control_plane[0]` |
| 6 | `kubeadm-join-cp` | остальные control-plane |
| 7 | `kubeadm-join-worker` | workers |
| 8 | `cni-cilium` | localhost через Kubernetes API |
| 9 | `gateway-api` | localhost через Kubernetes API |
| 10 | `nfs-csi` | localhost через Kubernetes API |

Последние роли не настраивают контроллер по SSH. Они запускают модули на контроллере, а изменяют ресурсы кластера через `kubeconfig`.

## Идемпотентность

**Идемпотентность** означает, что повторное выполнение с теми же входными данными не должно каждый раз создавать новое состояние или ломать существующее.

Примеры:

- пакет уже установлен — `dnf` ничего не меняет;
- `/etc/kubernetes/admin.conf` существует — `kubeadm init` пропускается;
- `/etc/kubernetes/kubelet.conf` существует — join узла пропускается;
- шаблон не изменился — файл не перезаписывается и handler не вызывается.

Но идемпотентность не означает «всегда безопасно»:

- изменился шаблон — файл будет обновлён;
- изменились параметры StorageClass — роль специально пересоздаст объект;
- команды создания token/certificate-key могут выполниться повторно;
- некоторые shell-задачи сами определяют `changed_when`.

Перед повторным запуском читайте изменённые переменные и соответствующую роль.

## Модули лучше shell

Ansible может выполнить любую shell-команду, но специализированный модуль обычно лучше:

```yaml
ansible.builtin.systemd:
  name: containerd
  enabled: true
  state: started
```

Модуль умеет сравнивать состояние и сообщать `changed`. Shell используют там, где нужна собственная логика, например для поиска LVM-устройств или включения offline-памяти.

## Факты и условия

**Facts** — сведения об узле, собранные Ansible: адреса, память, ОС, интерфейсы.

Например:

```yaml
ansible_facts.default_ipv4.interface
```

позволяет выбрать основной интерфейс, не hardcode `eth0`.

**when** задаёт условие:

```yaml
when: ansible_facts.swaptotal_mb | int > 0
```

Задача отключения swap не выполняется, если его уже нет.

## Шаблоны Jinja2

**Jinja2** подставляет переменные и выполняет простую логику в шаблоне.

Пример условия из `gateway.yaml.j2`:

```text
{% if gateway_https_enabled %}
# добавить HTTPS listener
{% endif %}
```

Шаблон — итоговый YAML, поэтому отступы после подстановки так же важны, как в обычном манифесте. Ошибка в Jinja может стать ошибкой YAML или неправильным ресурсом.

## Handlers

**Handler** реагирует на изменение задачи. Например, изменение конфигурации containerd уведомляет handler перезапуска.

Это позволяет не перезапускать службу при каждом безрезультатном прогоне. Handler обычно выполняется в конце play.

## Переменные и их источники

В проекте есть два набора group vars:

| Файл | Назначение |
|---|---|
| `ansible/group_vars/all.yml` | статические версии и параметры кластера |
| `ansible/inventory/group_vars/all.yml` | сгенерированные Terraform VIP, DNS, domain |

Ansible объединяет подходящие group vars inventory и playbook. Не дублируйте один и тот же ключ в обоих без понимания приоритета: это усложняет поиск источника значения.

Проверить фактическую переменную на узле:

```bash
ansible k8s-cp-1 -m debug -a 'var=kube_vip_address'
```

Для localhost:

```bash
ansible localhost -c local -m debug -a 'var=cilium_version'
```

## Теги

**Теги** выбирают часть playbook:

- `bootstrap` — ОС, containerd, пакеты;
- `kubevip` — kube-vip;
- `init` — первичная инициализация и перевыпуск join-артефактов;
- `join`, `join-cp`, `join-worker` — присоединение;
- `addons`, `cilium`, `gateway`, `nfs-csi` — дополнения.

Просмотр доступных тегов и задач:

```bash
ansible-playbook site.yml --list-tags
ansible-playbook site.yml --list-tasks
```

При добавлении worker репозиторий рекомендует:

```bash
ansible-playbook site.yml --tags bootstrap,init,join-worker
```

`init` здесь нужен не для повторного создания кластера: существующий `admin.conf` защищает от повторного init, а остальные задачи роли обновляют join-токен и certificate-key.

:::caution[Точечный запуск требует понимания зависимостей]
Пропуск предыдущих ролей не переносит их результат заново. Например, join без свежих артефактов может завершиться ошибкой.
:::

## Почему не только Ansible

Ansible может создать ВМ через модули Proxmox, но Terraform лучше хранит граф инфраструктурных ресурсов, показывает план изменений и управляет их жизненным циклом через state.

В проекте инструменты выполняют сильные стороны каждого:

```text
Terraform: создать и связать ресурсы
Ansible:   последовательно настроить системы и проверить результат
```

## Попробуйте сами

В каталоге `ansible` выполните `ansible-inventory --graph` и `ansible-playbook site.yml --list-tasks`. Сопоставьте список задач с таблицей порядка ролей выше и найдите, какая роль выполняется только на `control_plane[0]`. Ничего не запускайте на изменение.

## Проверьте себя

- Что такое inventory, play, task и role?
- Почему addons выполняются на localhost, но меняют кластер?
- Почему идемпотентный playbook всё равно может изменить систему?
- Для чего нужны facts, templates и handlers?
- Почему при добавлении worker включают тег `init`?

<details>
<summary>Показать ответы</summary>

- **Inventory, play, task, role.** Inventory — список узлов и групп, play — набор задач для группы, task — одно действие модуля, role — структурированный набор задач, шаблонов и переменных.
- **Addons на localhost.** Они запускают модули на контроллере и обращаются к Kubernetes API по `kubeconfig`, а меняют объекты в кластере.
- **Идемпотентность.** Она гарантирует отсутствие лишних повторных изменений при тех же входных данных, но изменившийся шаблон или переменная законно приводят к изменению.
- **Facts, templates, handlers.** Facts дают сведения об узле, templates подставляют переменные в конфигурацию, handlers реагируют на изменение (например, перезапуском службы).
- **Тег `init`.** Кроме инициализации, он обновляет join-токен и certificate-key, без которых новый worker не присоединится.
</details>
