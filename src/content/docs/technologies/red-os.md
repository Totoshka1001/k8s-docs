---
title: Подготовка РЕД ОС
description: Зачем проект меняет память, DNS, swap, sysctl, FORWARD, LVM, containerd и пакеты Kubernetes.
---

Роль `common` и первые этапы `containerd`/`kubeadm` готовят операционную систему. Это не косметические настройки: каждая устраняет конкретное препятствие для Kubernetes.

:::note[В этой главе]
**Нужно знать:** что такое служба systemd, пакет и файловая система.
**Узнаете:** зачем включать память, настраивать DNS, отключать swap и менять параметры ядра, и как проверить каждый шаг.
:::

## Почему РЕД ОС

Проект должен разворачиваться именно на РЕД ОС 8 и использовать её RPM-репозитории. Это важно для совместимости пакетов и поддержки выбранной платформы. Базовая последовательность подготовки узлов совпадает с [официальной инструкцией РЕД ОС по установке Kubernetes](https://redos.red-soft.ru/base/redos-8_0/8_0-administation/8_0-containers/8_0-kubernetes/8_0-kubernetes-containerd/): те же пакеты, модули ядра, sysctl и отключение swap.

Компромисс: инструкции для Ubuntu или generic Kubernetes нельзя копировать буквально. Отличаются имена пакетов, расположение CNI plugins и поведение сетевых служб.

Перед прогоном проверьте доступность нужных версий в подключённых репозиториях:

```bash
dnf list available 'kubernetes1.36*'
dnf list available containerd
```

## 1. Memory hotplug — самым первым

Шаблон Proxmox может передать параметр hotplug памяти. Тогда назначенная ВМ память состоит из базовой и горячеподключённых блоков, которые ядро оставляет offline.

Симптом: в Proxmox указано 4 GiB, а `free -h` видит значительно меньше. Пакетный менеджер может быть убит по OOM ещё до установки Kubernetes.

Роль:

1. Создаёт udev-правило `99-memory-hotplug-online.rules` для будущих блоков.
2. Проходит по `/sys/devices/system/memory/memory*` и переводит существующие offline-блоки в online.

Проверка:

```bash
free -h
grep -H . /sys/devices/system/memory/memory*/state
```

Много строк `offline` после роли — повод остановиться и разобраться до продолжения.

## 2. DNS через NetworkManager

Proxmox cloud-init получает `vm_dns` и `vm_domain`, но в используемой РЕД ОС они не применяются должным образом связкой NetworkManager + systemd-resolved.

Роль:

- отключает дальнейшее сетевое управление cloud-init через `99-disable-network-config.cfg`;
- находит connection основного интерфейса;
- задаёт DNS и search domain через `nmcli`;
- применяет изменения через `nmcli device reapply`.

Это пример разделения ответственности: cloud-init задаёт первичную ВМ, Ansible обеспечивает фактическое состояние ОС.

Проверка:

```bash
nmcli device show
resolvectl status
getent hosts <ИМЯ-REGISTRY>
```

:::caution[Отключение network config у cloud-init — осознанное решение]
Если позже изменить IP только в Terraform, не ожидайте, что cloud-init сам обновит существующую ВМ. Сетью теперь совместно управляют NetworkManager и код проекта.
:::

## 3. Отключение swap

Роль выключает swap сейчас и комментирует соответствующие записи `/etc/fstab`.

Проверка:

```bash
swapon --show
free -h
grep -v '^#' /etc/fstab
```

Пустой `swapon --show` означает отсутствие активных swap-областей. Пример нормального вывода:

```text
$ swapon --show
(пусто)
```

Строка `Swap: 0B 0B 0B` в `free -h` подтверждает то же самое. Если swap появился снова после перезагрузки, значит запись в `/etc/fstab` не была закомментирована.

## 4. Модули и сетевые параметры ядра

Загружаются модули:

- `overlay`;
- `br_netfilter`.

В `/etc/sysctl.d/99-kubernetes-cri.conf` сохраняются:

```text
net.bridge.bridge-nf-call-iptables = 1
net.bridge.bridge-nf-call-ip6tables = 1
net.ipv4.ip_forward = 1
```

Они разрешают необходимую обработку bridge-трафика и пересылку IPv4-пакетов. Без forwarding узел не сможет нормально маршрутизировать сетевой трафик Pod'ов.

Проверка:

```bash
sysctl net.bridge.bridge-nf-call-iptables
sysctl net.bridge.bridge-nf-call-ip6tables
sysctl net.ipv4.ip_forward
```

Ожидаемый вывод — `= 1` в каждой строке:

```text
net.bridge.bridge-nf-call-iptables = 1
net.bridge.bridge-nf-call-ip6tables = 1
net.ipv4.ip_forward = 1
```

Значение `0` означает, что файл из `/etc/sysctl.d/` не применился: проверьте, что модуль `br_netfilter` загружен, и выполните `sysctl --system`.

## 5. systemd-resolved

Если `systemd-resolved` активен, роль задаёт `DNSStubListener=no` и перезапускает службу.

Stub listener обычно принимает локальные DNS-запросы на `127.0.0.53`. В кластере с собственным DNS и перенаправлениями такая схема может создавать конфликты и петли. Проект отключает stub и использует настроенные upstream DNS.

Проверка:

```bash
systemctl is-active systemd-resolved
resolvectl status
cat /etc/resolv.conf
```

## 6. FORWARD ACCEPT

По [официальной инструкции РЕД ОС](https://redos.red-soft.ru/base/redos-8_0/8_0-administation/8_0-containers/8_0-kubernetes/8_0-kubernetes-containerd/) роль устанавливает:

```bash
iptables -P FORWARD ACCEPT
```

и закрепляет это через `kubernetes-forward.service`.

Политика `FORWARD` определяет судьбу транзитных пакетов. `ACCEPT` разрешает их по умолчанию. Одноразовой команды недостаточно, поэтому systemd unit восстанавливает её после перезагрузки.

Это широкое разрешение. В изолированной лаборатории оно упрощает стенд; для production нужна отдельная модель firewall и NetworkPolicy, а не бездумное копирование.

## 7. Расширение диска

После увеличения диска Terraform роль определяет корневой LV и последовательно запускает:

```text
growpart   — расширить раздел
pvresize   — сообщить LVM о новом размере PV
lvextend   — отдать свободное место корневому LV
xfs_growfs / resize2fs — расширить файловую систему
```

Задачи допускают ситуацию «изменений нет», поэтому повторный прогон не требует каждый раз увеличивать диск.

Проверка до и после:

```bash
lsblk
pvs
lvs
df -h /
```

:::danger[Не запускайте цепочку вручную вслепую]
Команды вычисляются для конкретной разметки шаблона. Другой диск, несколько PV или нестандартный корневой раздел требуют анализа и изменения роли.
:::

## 8. containerd и registry

Роль `containerd`:

- ставит `containerd` и `containernetworking-plugins` из РЕД ОС;
- ищет фактический `bin_dir` по установленному плагину `bridge`;
- генерирует `/etc/containerd/config.toml` из `containerd config default`;
- включает `SystemdCgroup = true`;
- настраивает `/etc/containerd/certs.d`.

Для каждого элемента `containerd_insecure_registries` создаётся `hosts.toml` с HTTP-доступом.

```yaml
containerd_insecure_registries:
  - registry.example.com
```

Список должен содержать только те registry, которые действительно работают по HTTP и которым вы доверяете в лаборатории. Для HTTPS registry такая настройка не нужна.

Проверка:

```bash
systemctl status containerd
containerd config dump
sudo crictl info
```

Роль пересобирает основной config при каждом прогоне. Ручные правки `/etc/containerd/config.toml` могут исчезнуть; расширения следует передавать через предусмотренную `containerd_extra_config` или менять роль.

## 9. Пакеты Kubernetes и защита версии

Роль `kubeadm` ставит:

```text
kubernetes1.36
kubernetes1.36-kubeadm
iproute-tc
cri-tools1.36 — если доступен в репозитории
```

Мета-пакет Kubernetes подтягивает компоненты master/node. `cri-tools` предоставляет `crictl`; его устанавливают явно, чтобы не зависеть от включённых weak dependencies dnf.

Затем в `/etc/dnf/dnf.conf` добавляется:

```ini
exclude=kubernetes1.36*
```

Обычный `dnf update` не обновит Kubernetes случайно. Осознанное обновление выполняется с `--disableexcludes=main` и описано в [эксплуатации](/operations/upgrade/).

Проверка:

```bash
kubeadm version -o short
kubelet --version
rpm -qa 'kubernetes1.36*'
systemctl is-enabled kubelet
```

Kubelet может постоянно перезапускаться до `kubeadm init/join`: у него ещё нет нужной конфигурации. До инициализации это ожидаемо.

## Безопасность шаблона

Отключённые firewalld и SELinux упрощают учебное развёртывание, но уменьшают защиту. Не переносите это допущение на production без анализа. Правильный production-путь — настроить необходимые правила и политики, а не отключать механизмы безопасности навсегда.

## Попробуйте сами

На любом узле выполните `free -h`, `swapon --show` и `sysctl net.ipv4.ip_forward`. Объясните, какое значение каждого из них ожидает проект и что оно значит. Только чтение — ничего не меняйте.

## Проверьте себя

- Почему память включают до установки пакетов?
- Зачем сохранять настройки модулей и sysctl в файлах?
- Чем `growpart` отличается от `xfs_growfs`?
- Почему старые рецепты registry для containerd 1.x могут не сработать?
- Зачем защищать пакеты Kubernetes от общего `dnf update`?

<details>
<summary>Показать ответы</summary>

- **Память первой.** Иначе `dnf` и установка пакетов могут быть убиты по OOM ещё до появления Kubernetes.
- **Файлы в `/etc`.** Команда меняет только текущее состояние, а файлы в `/etc/sysctl.d` и `/etc/modules-load.d` возвращают настройки после перезагрузки.
- **`growpart` и `xfs_growfs`.** `growpart` расширяет раздел, `xfs_growfs` — файловую систему внутри него; между ними LVM обновляется через `pvresize` и `lvextend`.
- **Старые рецепты registry.** containerd 2.x использует `certs.d/hosts.toml`, а старые ключи `io.containerd.grpc.v1.cri` могут просто не дать эффекта.
- **Защита пакетов.** `exclude` не даёт общему `dnf update` незаметно обновить Kubernetes; обновление выполняется осознанно по инструкции.
</details>
