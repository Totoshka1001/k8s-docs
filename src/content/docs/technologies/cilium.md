---
title: Cilium и сеть кластера
description: CNI, eBPF, замена kube-proxy, LoadBalancer IPAM и L2 Announcements без MetalLB.
---

Cilium в проекте решает две большие задачи: соединяет Pod'ы и узлы как CNI и предоставляет внешние LoadBalancer-адреса сервисам.

:::note[В этой главе]
**Нужно знать:** что такое Pod, Service и IP-адрес.
**Узнаете:** зачем нужен CNI, что такое eBPF без подробностей, как Cilium заменяет kube-proxy и выдаёт внешние адреса в локальной сети.
:::

## Сначала: зачем CNI

У каждого Pod'а есть IP, но Kubernetes сам по себе не строит всю необходимую сетевую инфраструктуру между узлами. Это делает **CNI-плагин**.

Он должен обеспечить:

- выделение адресов Pod'ам;
- маршрутизацию между узлами;
- сетевые правила;
- интеграцию с Service и другими функциями кластера.

До рабочего CNI узлы могут оставаться `NotReady`, а системные Pod'ы — `Pending`. Поэтому роль Cilium идёт после создания и присоединения узлов, но до финальной приёмки.

## Почему Cilium

Cilium использует **eBPF** — технологию выполнения специальных проверяемых программ в ядре Linux. На высоком уровне это позволяет эффективно обрабатывать сетевые пакеты и реализовать функции Service без классического kube-proxy.

В проекте важны именно сочетание возможностей:

- CNI для Pod network;
- kube-proxy replacement;
- Service load balancing;
- LoadBalancer IP Address Management;
- L2 Announcements;
- NetworkPolicy как доступная возможность экосистемы.

Альтернативы вроде Calico или Flannel способны обеспечить CNI, но конкретная связка «CNI + замена kube-proxy + LB IPAM + L2» является причиной выбора Cilium. Добавлять MetalLB только для адресов тогда не требуется.

Цена: требования к ядру, собственная модель диагностики и необходимость следить за совместимостью версий Cilium и Kubernetes.

## Параметры Helm в роли

Роль `cni-cilium` устанавливает чарт с важными значениями:

```yaml
kubeProxyReplacement: "true"
k8sServiceHost: <VIP>
k8sServicePort: 6443
l2announcements:
  enabled: true
externalIPs:
  enabled: true
operator:
  replicas: 2
ipam:
  operator:
    clusterPoolIPv4PodCIDRList:
      - 10.244.0.0/16
```

Разберём их.

### kubeProxyReplacement

Cilium берёт на себя обработку Service вместо kube-proxy. Именно поэтому kubeadm пропускает addon kube-proxy.

Устанавливать обратно kube-proxy «для проверки» не нужно: две реализации могут конфликтовать. При обновлении kubeadm также используют `--skip-phases=addon/kube-proxy`.

### k8sServiceHost и k8sServicePort

Cilium сообщают прямой адрес Kubernetes API — VIP и порт 6443. Это позволяет агентам обращаться к API без зависимости от внутреннего Service `kubernetes`, который сам относится к настраиваемой сети.

### operator.replicas = 2

Cilium Operator получает две реплики для управляющих функций. Это не означает «два агента на узел»: Cilium agent обычно работает как DaemonSet на каждом подходящем узле.

### Pod CIDR

`clusterPoolIPv4PodCIDRList` должен совпадать с `pod_network_cidr` в kubeadm. Если в одном месте указать `10.244.0.0/16`, а в другом другой диапазон без согласованной конфигурации, получите проблемы адресации и маршрутизации.

## LoadBalancer IPAM

Kubernetes Service типа LoadBalancer требует внешний IP. В облаке его выдаёт облачный контроллер. В локальном кластере эту задачу выполняет Cilium.

Шаблон `CiliumLoadBalancerIPPool`:

```yaml
apiVersion: cilium.io/v2
kind: CiliumLoadBalancerIPPool
metadata:
  name: default
spec:
  blocks:
    - cidr: 192.168.1.200/29
```

Это пример, не обязательное значение. Адреса пула должны:

- принадлежать правильной сети;
- быть свободными;
- не входить в DHCP;
- не совпадать с узлами, VIP API и другими устройствами;
- маршрутизироваться от ваших клиентов.

Для одного адреса допустим `/32`, например `192.168.1.200/32`.

## L2 Announcements

Сам по себе IP в ресурсе Service не заставляет сеть отправлять на него пакеты. `CiliumL2AnnouncementPolicy` включает объявление LoadBalancer IP на уровне локальной сети:

```yaml
apiVersion: cilium.io/v2alpha1
kind: CiliumL2AnnouncementPolicy
metadata:
  name: default
spec:
  loadBalancerIPs: true
```

Cilium отвечает на ARP-запросы для назначенного адреса, и клиенты локальной сети узнают, куда отправлять Ethernet-кадры.

Это не работает как универсальный публичный балансировщик в произвольной routed-сети. Для другой топологии могут понадобиться BGP, внешний балансировщик или облачный LB.

## externalTrafficPolicy: Cluster

Для Envoy Service выбрано:

```yaml
externalTrafficPolicy: Cluster
```

Трафик, пришедший на узел, может быть перенаправлен к Pod'у на другом узле. Это хорошо сочетается с L2 announcements: узел без локального Envoy Pod'а не становится тупиком.

Альтернатива `Local` сохраняет исходный адрес клиента проще и избегает дополнительного hop, но требует, чтобы на принимающем узле был локальный backend и корректно настроенная маршрутизация/анонсы. При неправильной конфигурации часть трафика теряется.

Компромисс `Cluster` — возможный дополнительный сетевой hop и особенности сохранения source IP. Для учебного стенда предсказуемость важнее.

## Почему нет MetalLB

MetalLB тоже выдаёт LoadBalancer IP и поддерживает L2/BGP. Но здесь эти функции уже выполняет Cilium.

Два компонента, независимо управляющие пулами и анонсами, добавили бы сложность и риск двойного назначения адресов. Поэтому выбран один владелец функции.

## Проверка

На контроллере:

```bash
kubectl -n kube-system get pods -l k8s-app=cilium -o wide
kubectl -n kube-system get pods -l name=cilium-operator -o wide
kubectl get nodes
kubectl get ciliumloadbalancerippool
kubectl get ciliuml2announcementpolicy
kubectl get svc -A
```

Ожидаемо:

- Cilium agents `Running` на узлах;
- две реплики operator доступны при достаточных ресурсах;
- узлы `Ready`;
- pool и policy существуют;
- Service LoadBalancer получает `EXTERNAL-IP` из заданного пула.

Пример вывода:

```text
NAME                 STATUS   ROLES           AGE   VERSION
k8s-cp-1             Ready    control-plane   10d   v1.36.5
k8s-worker-1         Ready    <none>          10d   v1.36.5

NAMESPACE     NAME         TYPE           CLUSTER-IP     EXTERNAL-IP    PORT(S)
envoy-gateway envoy        LoadBalancer   10.96.12.7     192.168.1.200  80:31234/TCP
```

Если узлы перешли в `Ready` сразу после установки Cilium — это и есть основной признак работающего CNI.

Поле `<pending>` у EXTERNAL-IP означает, что назначение ещё не произошло. Смотрите события Service и логи Cilium:

```bash
kubectl describe svc -n <NAMESPACE> <ИМЯ>
kubectl -n kube-system logs -l k8s-app=cilium --tail=100
```

Если у DaemonSet несколько Pod'ов, команда с selector может выбрать не все журналы. Для точной диагностики укажите имя конкретного Cilium Pod'а и, при необходимости, `--previous`.

## Типичные причины ошибок

- Pod CIDR пересекается с физической сетью.
- LB pool пересекается с DHCP или VIP.
- Клиент находится в другой L2-сети.
- Cilium несовместим с версией Kubernetes или ядром.
- Узлы не Ready из-за ранее неустановленного CNI.
- Кто-то установил kube-proxy после Cilium.
- Ожидание двух replicas невозможно из-за ресурсов или правил размещения.

## Попробуйте сами

Выполните `kubectl get ciliumloadbalancerippool -o yaml` и `kubectl get ciliuml2announcementpolicy -o yaml`. Найдите CIDR пула и объясните, что произойдёт, если он пересечётся с DHCP-диапазоном вашего роутера. Только чтение.

## Проверьте себя

- Какие две задачи Cilium заменяют в этом проекте?
- Почему не нужен отдельный MetalLB?
- Чем IP Pool отличается от L2 Announcement Policy?
- Почему `k8sServiceHost` указывает на VIP?
- Какой компромисс у `externalTrafficPolicy: Cluster`?
- Почему Pod CIDR нельзя выбирать совпадающим с сетью ВМ?

<details>
<summary>Показать ответы</summary>

- **Две задачи.** Cilium работает как CNI для Pod'ов и заменяет kube-proxy, одновременно выдавая LoadBalancer IP.
- **MetalLB.** Его функции (пул адресов и L2-анонсы) уже выполняет Cilium; два владельца пулов создали бы конфликт.
- **Pool и Policy.** Pool определяет, какие адреса можно выдать, Policy разрешает объявлять их в локальной сети через ARP.
- **`k8sServiceHost`.** Агентам нужен прямой адрес API, а VIP остаётся постоянным при отказе отдельной control-plane.
- **`Cluster`.** Возможен лишний сетевой переход между узлами, но узел без локального Envoy не становится тупиком.
- **Pod CIDR.** При пересечении с сетью ВМ узел не поймёт, куда отправлять пакеты, и связь Pod'ов сломается.
</details>
