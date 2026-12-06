---
title: kubeadm, HA и kube-vip
description: Инициализация кластера, постоянный VIP API, сертификаты, join и последовательность запуска.
---

kubeadm создаёт Kubernetes на подготовленных Linux-узлах. Но одна команда `kubeadm init` — лишь часть процесса: проекту нужны постоянный адрес API, три control-plane и безопасное присоединение остальных узлов.

:::note[В этой главе]
**Нужно знать:** что такое API server, etcd и Pod (глава [«Как устроен Kubernetes»](/basics/kubernetes/)).
**Узнаете:** зачем API постоянный VIP, почему kube-vip не может подняться сразу, чем join control-plane отличается от join worker и почему три узла — минимум для HA.
:::

## Почему kubeadm

kubeadm подходит, потому что проект управляет собственными ВМ и хочет показать устройство стандартного кластера:

- компоненты control plane запускаются как static Pod'ы;
- kubeadm создаёт сертификаты и базовую конфигурацию;
- узлы присоединяются стандартным способом;
- обновления выполняются через знакомый `kubeadm upgrade`.

В отличие от managed Kubernetes, вы сами управляете etcd, API, сертификатами и обновлениями. В отличие от k3s, здесь меньше скрытых решений и ближе состав к классическому kubeadm-кластеру, но больше ручной ответственности.

## Зафиксированные версии

В `ansible/group_vars/all.yml` проект фиксирует, среди прочего:

```yaml
k8s_minor_version: "1.36"
k8s_version: "1.36.5"
kube_vip_version: "v1.3.1"
cilium_version: "1.20.4"
```

Это версии **конкретного снимка проекта**, а не обещание, что они останутся новейшими. `k8s_minor_version` участвует в имени RPM, полная `k8s_version` передаётся kubeadm с префиксом `v`.

Перед новым стендом сверяйте доступность RPM и совместимость Cilium. Не меняйте только одну цифру, игнорируя остальные компоненты.

## Зачем VIP для API

Если kubectl обращается к одной control-plane напрямую, её отказ делает этот адрес недоступным даже при работающих остальных.

**VIP (Virtual IP)** — общий виртуальный адрес управления. В проекте:

```text
https://<kube_vip_address>:6443
```

Его получают:

- kubeconfig администратора;
- параметры kubeadm init/join;
- настройки Cilium для доступа к API;
- сертификат API server через `apiserver-cert-extra-sans`.

VIP — не адрес какой-то одной ВМ и не Service типа LoadBalancer. Он существует на сетевом уровне управляющих узлов.

## Как kube-vip реализует VIP

**kube-vip** работает как static Pod на control-plane узлах в ARP-режиме:

- узлы участвуют в leader election;
- лидер объявляет VIP в локальной L2-сети через ARP;
- при потере лидера другой узел может занять его роль.

ARP-подход прост для локальной сети и не требует внешнего балансировщика. Компромисс — зависимость от L2 и отсутствие распределения запросов как у полноценного кластера балансировщиков: это прежде всего механизм доступности адреса.

## Почему манифест генерируют командой

Роль `kube-vip` не поддерживает вручную длинный YAML для каждой версии. Она вызывает:

```bash
/kube-vip manifest pod \
  --interface <ИНТЕРФЕЙС> \
  --address <VIP> \
  --controlplane \
  --arp \
  --leaderElection
```

Поскольку бинарного kube-vip на узле нет, команда запускается в контейнере через `ctr run`. Образ зафиксирован переменной `kube_vip_version`.

Так аргументы и переменные окружения манифеста соответствуют самой версии kube-vip. Интерфейс определяется фактом Ansible, если `kube_vip_interface` пуст.

Роль генерирует манифест при каждом прогоне во временный файл и сравнивает его с `/etc/kubernetes/manifests/kube-vip.yaml`:

- файлы совпали — манифест не трогают (`MANIFEST_UNCHANGED`);
- файлы различаются — манифест заменяют (`MANIFEST_UPDATED`), и kubelet перезапускает static Pod с новыми параметрами.

Поэтому изменение VIP или интерфейса в переменных применяется повторным прогоном роли. Но менять VIP на работающем кластере всё равно нельзя «на лету»: старый адрес уже прописан в сертификате API server, kubeconfig и настройках Cilium, поэтому нужна отдельная процедура, а не только повторный playbook.

## Временная проблема «курицы и яйца»

Для leader election kube-vip нужны права RBAC в Kubernetes API. Но общий адрес API ещё не поднят, потому что kube-vip ждёт эти права.

Проект разрывает цикл:

1. `kubeadm init` запускается на первой control-plane и включает VIP в endpoint и SAN сертификата.
2. С первой ноды забирается `admin.conf`.
3. Создаётся временный `admin-node.conf`, где server заменён на прямой IP первой ноды.
4. Через прямой IP проверяется `/healthz`.
5. Создаются ClusterRole и Binding для kube-vip.
6. kube-vip получает lease, выбирает лидера и поднимает VIP.
7. Проект ждёт ответ API уже через VIP.
8. Дальше используется обычный `admin.conf` с VIP.

Это одна из самых важных последовательностей репозитория. При диагностике сначала выясните, на каком её шаге вы находитесь.

## Что делает kubeadm init

Упрощённо роль выполняет:

```bash
kubeadm init \
  --control-plane-endpoint=<VIP>:6443 \
  --pod-network-cidr=10.244.0.0/16 \
  --kubernetes-version=v1.36.5 \
  --apiserver-cert-extra-sans=<VIP> \
  --upload-certs \
  --skip-phases=addon/kube-proxy
```

Значения флагов:

- `control-plane-endpoint` — постоянный адрес API для всего кластера;
- `pod-network-cidr` — адресное пространство Pod'ов;
- `kubernetes-version` — точная версия;
- `apiserver-cert-extra-sans` — добавляет VIP в TLS-сертификат;
- `upload-certs` — загружает шифрованные контрольные сертификаты для присоединения других control-plane;
- `skip-phases=addon/kube-proxy` — не устанавливает kube-proxy, заменённый Cilium.

`kubeadm init` запускается только при отсутствии `/etc/kubernetes/admin.conf`.

## Присоединение control-plane

Для остальных control-plane нужен обычный join-токен, hash CA и **certificate-key**:

```bash
kubeadm join <VIP>:6443 \
  --token <TOKEN> \
  --discovery-token-ca-cert-hash sha256:<HASH> \
  --control-plane \
  --certificate-key <CERTIFICATE-KEY>
```

`--control-plane` меняет тип узла, а certificate-key позволяет получить необходимые сертификаты управляющего узла.

## Присоединение workers

Worker использует token и hash CA, но не certificate-key:

```bash
kubeadm join <VIP>:6443 \
  --token <TOKEN> \
  --discovery-token-ca-cert-hash sha256:<HASH>
```

Hash позволяет проверить публичный ключ CA при discovery. Не заменяйте его бездумным небезопасным пропуском проверки.

## Join-артефакты

Каталог на контроллере:

```text
ansible/inventory/.join/
├── admin.conf
├── admin-node.conf
├── token
├── ca-cert-hash
└── certificate-key
```

Позже там могут появиться TLS-файлы Gateway.

- join token обычно действует 24 часа;
- certificate-key действует 2 часа;
- `admin.conf` даёт административный доступ;
- файлы имеют ограниченные права и исключены из Git.

Повторный тег `init` перевыпускает token и certificate-key. Сам `kubeadm init` при этом пропускается благодаря проверке `admin.conf`.

:::danger[Это секреты]
Не добавляйте `.join` в Git и не вставляйте реальные token, certificate-key или admin.conf в сообщения об ошибках. Для публикации диагностики удаляйте такие данные.
:::

## Почему три control-plane

kubeadm размещает etcd на control-plane узлах — схема **stacked etcd**.

Для записи etcd нужен кворум — большинство:

| Узлов etcd | Кворум | Допустимый отказ без потери кворума |
|---|---|---|
| 1 | 1 | 0 |
| 2 | 2 | 0 |
| 3 | 2 | 1 |
| 4 | 3 | 1 |
| 5 | 3 | 2 |

Чётное число добавляет узел, но не всегда увеличивает допустимое число отказов. Для небольшого HA-стенда три — разумный минимум.

Все три узла должны иметь стабильные диски и сеть. Разместите их на разных физических хостах, если хотите переживать отказ хоста.

## Проверка

```bash
export KUBECONFIG="$PWD/inventory/.join/admin.conf"
kubectl get nodes -o wide
kubectl -n kube-system get pods -o wide
kubectl -n kube-system get ds
```

Ожидаемо:

- все созданные узлы со временем `Ready`;
- API server, etcd, controller manager, scheduler работают;
- `kube-proxy` отсутствует;
- узлы остаются `NotReady`, пока не установлен и не запущен CNI — это нормальный промежуточный этап.

Пример `kubectl get nodes` до установки CNI:

```text
NAME       STATUS     ROLES           AGE   VERSION
k8s-cp-1   NotReady   control-plane   3m    v1.36.5
k8s-cp-2   NotReady   control-plane   1m    v1.36.5
```

`NotReady` на этом шаге — не ошибка: сети Pod'ов ещё нет. Если узел остаётся `NotReady` уже после установки Cilium, смотрите `kubectl describe node` и `journalctl -u kubelet`.

На control-plane:

```bash
ip address show
ls -l /etc/kubernetes/manifests/
journalctl -u kubelet -n 100 --no-pager
```

## Попробуйте сами

Выполните `kubectl -n kube-system get pods -o wide` и найдите Pod'ы `kube-apiserver`, `etcd` и `kube-vip` на каждом control-plane. Объясните, почему в имени Pod'а есть имя узла и почему VIP не виден как адрес конкретной ВМ (`ip address show` на узлах). Только чтение.

## Проверьте себя

- Зачем API нужен отдельный VIP?
- Почему kube-vip сначала не может поднять VIP без RBAC?
- Зачем нужен временный `admin-node.conf`?
- Чем join control-plane отличается от join worker?
- Почему при обновлении тоже важно пропускать addon kube-proxy?
- Почему четыре etcd-узла переживают столько же отказов, сколько три?

<details>
<summary>Показать ответы</summary>

- **VIP.** Он не привязан к одной ВМ: при отказе лидера адрес переезжает на другой control-plane, и kubeconfig продолжает работать.
- **RBAC.** kube-vip работает внутри кластера и должен читать объекты через API, но API ещё не поднят без VIP — цикл разрывают временным доступом по IP первой ноды.
- **`admin-node.conf`.** Он обращается к API по прямому IP первой control-plane, чтобы выдать kube-vip права до появления VIP.
- **Join control-plane.** Добавляются `--control-plane` и `--certificate-key`, потому что узлу нужны сертификаты управляющего слоя.
- **kube-proxy.** В проекте его роль выполняет Cilium; установка kube-proxy создала бы конфликтующие правила Service.
- **Четыре etcd.** Кворум для четырёх — три, поэтому без потери записи допустим отказ только одного узла, как и у трёх, но ресурсов расходуется больше.
</details>
