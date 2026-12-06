---
title: Проверка кластера
description: Критерии приёмки узлов, компонентов, VIP, Cilium, Gateway, Helm и хранилища.
---

Проверяйте кластер слоями. Так проще понять, работает ли базовый Kubernetes или проблема находится в одном из дополнений.

:::note[В этой главе]
**Нужно знать:** что такое узел, Pod и Service.
**Узнаете:** как последовательно проверить узлы, API через VIP, системные компоненты, Cilium, Gateway и хранилище, и как выглядит нормальный результат каждого слоя.
:::

Все команды выполняются на контроллере из каталога `ansible`.

## 0. Установите kubeconfig

```bash
export KUBECONFIG="$PWD/inventory/.join/admin.conf"
kubectl config current-context
```

Если kubectl не может подключиться, сначала проверьте VIP и файл, а не работоспособность приложений.

## 1. Узлы

```bash
kubectl get nodes -o wide
```

Ожидается:

- все control-plane и workers присутствуют;
- статус `Ready`;
- правильные InternalIP;
- версия Kubernetes соответствует установленной.

Один `NotReady` — уже причина остановиться и читать [диагностику](/operations/troubleshooting/).

Дополнительно:

```bash
kubectl get nodes -L node-role.kubernetes.io/control-plane
kubectl describe node <ИМЯ-УЗЛА>
```

У control-plane ожидаются taint'ы, ограничивающие обычные рабочие нагрузки. У workers их быть не должно без вашей отдельной конфигурации.

## 2. API через VIP

```bash
curl -vk https://<KUBE_VIP_ADDRESS>:6443/healthz
```

Ожидаемый ответ:

```text
ok
```

`-k` здесь используется только потому, что учебная PKI не обязана быть доверенной системному CA. Проверьте также:

```bash
kubectl cluster-info
```

## 3. Системные Pod'ы

```bash
kubectl -n kube-system get pods -o wide
```

Проверьте:

- `etcd` на control-plane;
- `kube-apiserver`;
- `kube-controller-manager`;
- `kube-scheduler`;
- `kube-vip`;
- Cilium agents и operator;
- CoreDNS после установки CNI.

`Running` не всегда означает готовность: смотрите `READY`, число restarts и conditions.

```bash
kubectl -n kube-system get ds
```

DaemonSet `kube-proxy` должен отсутствовать. Его наличие после установки Cilium требует отдельного разбирательства.

## 4. Cilium и адресация

```bash
kubectl get ciliumloadbalancerippool
kubectl get ciliuml2announcementpolicy
kubectl get nodes
```

Проверьте, что pool соответствует вашему CIDR и не содержит VIP API.

Ожидаемые ресурсы можно посмотреть подробно:

```bash
kubectl describe ciliumloadbalancerippool default
kubectl describe ciliuml2announcementpolicy default
```

Если узлы Ready, базовый CNI работает, но это ещё не доказывает доступность LoadBalancer IP из вашей клиентской сети.

## 5. Envoy Gateway

```bash
kubectl get gatewayclass envoy-gateway
kubectl -n gateway get gateway main
kubectl -n envoy-gateway-system get pods,svc -o wide
```

Проверки:

- GatewayClass `Accepted=True`;
- Gateway имеет нужные listeners;
- контроллер и Envoy Proxy работают;
- Envoy Service имеет `EXTERNAL-IP` из пула Cilium, если для него предусмотрен LoadBalancer.

Подробности:

```bash
kubectl -n gateway describe gateway main
kubectl -n envoy-gateway-system get svc
```

Если EXTERNAL-IP `<pending>`, смотрите события Service и Cilium.

## 6. NFS CSI

```bash
kubectl -n kube-system get pods | grep csi-nfs
kubectl get storageclass nfs-csi
kubectl describe storageclass nfs-csi
```

Проверьте controller и node plugin, наличие класса и параметры server/share.

Наличие StorageClass ещё не доказывает монтирование. Реальную проверку выполняйте тестовым PVC в [лаборатории хранилища](/practice/storage-lab/).

## 7. Helm releases

```bash
helm list -A
helm status cilium -n kube-system
helm status envoy-gateway -n envoy-gateway-system
helm status csi-driver-nfs -n kube-system
```

Нормальное состояние release — `deployed`. Ошибки установки могут быть видны и здесь, и в ресурсах Kubernetes.

## 8. Приложение и внешний доступ

Финальная сквозная проверка описана в [Первом приложении](/practice/first-app/):

1. Deployment и Service становятся готовыми.
2. HTTPRoute принимается Gateway.
3. Запрос с правильным Host доходит до Pod'а.
4. При масштабировании остаётся работоспособность.

Только после этого можно считать цепочку «пользователь → Gateway → Service → Pod» проверенной.

## Проверьте себя

- Почему проверку начинают с узлов, а не с приложения?
- Что означает `Running`, но не `Ready` у Pod'а?
- Почему успешный `kubectl get nodes` ещё не доказывает доступность приложения из вашей сети?
- Зачем нужен отдельный тестовый PVC, если StorageClass уже создан?
- Что проверять первым, если `curl` к VIP возвращает ошибку?

<details>
<summary>Показать ответы</summary>

- **Слои снизу вверх.** Если не работают узлы или сеть, проверять приложение бессмысленно: ошибка будет той же, но дальше от причины.
- **`Running` без `Ready`.** Контейнер запущен, но не прошёл readinessProbe или ещё инициализируется, поэтому трафик ему не направляется.
- **Узлы и приложение.** `Ready` говорит о CNI и kubelet, но не о том, что LoadBalancer IP маршрутизируется до вашего клиента и что HTTPRoute принят.
- **Тестовый PVC.** Только он проверяет всю цепочку: StorageClass → CSI → NFS → монтирование в Pod.
- **Ошибка curl к VIP.** Сначала `curl -k https://<VIP>:6443/healthz` и Pod'ы kube-vip: возможно, проблема в самом VIP, а не в кластере.
</details>

## 9. Итоговая таблица

| Слой | Команда | Ожидание |
|---|---|---|
| Terraform | `terraform output` | адреса и inventory соответствуют плану |
| SSH | `ansible all -m ping` | `pong` со всех узлов |
| Узлы | `kubectl get nodes` | все Ready |
| API | `curl -k https://<VIP>:6443/healthz` | `ok` |
| Система | `kubectl -n kube-system get pods` | компоненты Running/Ready |
| Cilium | `kubectl get nodes` | CNI установлен, узлы Ready |
| Gateway | `kubectl get gatewayclass` | Accepted |
| Хранилище | `kubectl get sc nfs-csi` | параметры верны |
| Приложение | `curl -H 'Host: …' http://<IP>` | ответ backend |

## Что делать при ошибке

Не переустанавливайте всё сразу. Определите первый слой, который не проходит проверку, и соберите:

```bash
kubectl get <OBJECT> -o yaml
kubectl describe <OBJECT> <ИМЯ>
kubectl logs <POD> --previous
kubectl get events -A --sort-by=.lastTimestamp
```

Скрывайте токены, сертификаты и другие секреты перед отправкой вывода. Дальше используйте [пошаговую диагностику](/operations/troubleshooting/).
