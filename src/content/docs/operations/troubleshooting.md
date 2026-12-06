---
title: Диагностика по слоям
description: Как искать причину ошибки в Terraform, SSH, узлах, Kubernetes, Gateway и NFS без случайной переустановки.
---

Хорошая диагностика начинается не с перезапуска, а с вопроса: **на каком слое цепочка впервые перестала работать?**

:::note[В этой главе]
**Нужно знать:** базовые команды `kubectl get/describe/logs` ([шпаргалка](/reference/cheatsheet/)) и слои из [архитектуры](/start/architecture/).
**Узнаете:** как по симптому найти первый сломанный слой и какие данные собрать до любых изменений.
:::

## Общий метод

1. Зафиксируйте последнее изменение и точный текст ошибки.
2. Определите, где выполняется команда: контроллер, Proxmox, узел или внутри Pod'а.
3. Проверьте самый нижний возможный слой.
4. Соберите события и логи до изменений.
5. Меняйте одну вещь за раз и повторяйте проверку.

```text
Пользователь
→ DNS
→ LoadBalancer IP / L2
→ Gateway / Envoy
→ HTTPRoute
→ Service / endpoints
→ Pod / контейнер
→ узел / kubelet / containerd
→ сеть / Cilium
→ etcd / API / control plane
→ ОС / Proxmox / хранилище
```

Не всегда нужно проходить всю цепочку: начинайте с симптома.

## Terraform не подключается к Proxmox

Проверьте:

- URL API и порт 8006;
- DNS и маршрут с контроллера;
- действительность токена;
- права на ноду, пул и datastore;
- TLS-сертификат;
- время на машинах.

```bash
terraform plan
curl -vk https://<PVE>:8006/api2/json
```

Не включайте `tls_insecure` навсегда только чтобы скрыть ошибку сертификата.

## ВМ создана, но Ansible не подключается

```bash
ansible all -m ping
ssh -v <USER>@<IP>
```

Проверьте:

- IP из inventory;
- пользователя cloud-init;
- открытый ключ в ВМ;
- права `600` на закрытый ключ;
- доступность SSH-порта;
- guest agent и завершение первичной настройки.

`ansible ping` проверяет SSH и Python, а не только сеть.

## Падает роль common

Смотрите имя задачи и журнал на узле:

```bash
free -h
ip -brief address
nmcli device show
swapon --show
lsblk
df -h /
```

Типичные причины:

- offline memory blocks;
- неверный connection NetworkManager;
- DNS не применился;
- нестандартная разметка LVM;
- пакетный менеджер не может скачать зависимости.

## kubelet перезапускается

До init/join это ожидаемо. После инициализации:

```bash
systemctl status kubelet
journalctl -u kubelet -n 200 --no-pager
sudo crictl ps
```

Проверьте `/etc/kubernetes/kubelet.conf`, время, сертификаты, containerd и сеть до API.

## Узел NotReady

```bash
kubectl describe node <ИМЯ>
kubectl -n kube-system get pods -o wide
```

В `Conditions` и Events найдите причину. Частые варианты:

- CNI ещё не установлен;
- kubelet не запущен;
- нет сети до API;
- проблемы containerd;
- нехватка памяти или диска;
- сертификат/kubelet config.

Если Cilium Pod на узле не Running, смотрите его журнал конкретно на этом узле.

## Pod Pending

```bash
kubectl describe pod -n <NAMESPACE> <POD>
kubectl get events -n <NAMESPACE> --sort-by=.lastTimestamp
kubectl get nodes
```

Возможные причины:

- недостаточно CPU/RAM;
- неподходящие taints/taints tolerations;
- нет подходящего узла;
- PVC не Bound;
- ошибка сети CNI;
- правила размещения.

Scheduler обычно прямо пишет причину в Events.

## ImagePullBackOff

```bash
kubectl describe pod -n <NAMESPACE> <POD>
```

Проверьте:

- опечатку в registry/имени/теге;
- доступность registry с узла;
- DNS;
- credentials;
- HTTP/HTTPS и hosts.toml для containerd;
- наличие образа в нужном registry.

На узле можно проверить CRI без изменения контейнеров:

```bash
sudo crictl images
sudo crictl info
```

## CrashLoopBackOff

```bash
kubectl logs -n <NAMESPACE> <POD>
kubectl logs -n <NAMESPACE> <POD> --previous
kubectl describe pod -n <NAMESPACE> <POD>
```

`--previous` важен, когда текущий контейнер ещё не успел записать лог. Проверьте команду запуска, конфигурацию, права, probes и зависимости приложения.

## API по VIP недоступен

```bash
curl -vk https://<VIP>:6443/healthz
kubectl get nodes
```

На control-plane:

```bash
ip address show
ls -l /etc/kubernetes/manifests/kube-vip.yaml
journalctl -u kubelet -n 100 --no-pager
```

Проверьте:

- какой узел сейчас держит VIP;
- ARP в локальной сети;
- RBAC kube-vip;
- leader election;
- работу API server по прямому IP;
- TLS SAN для VIP.

Если прямой IP работает, а VIP нет, проблема ближе к kube-vip/L2, чем к приложениям.

## Cilium не выдаёт EXTERNAL-IP

```bash
kubectl get svc -A
kubectl describe svc -n <NAMESPACE> <SERVICE>
kubectl get ciliumloadbalancerippool
kubectl get ciliuml2announcementpolicy
kubectl -n kube-system get pods -l k8s-app=cilium -o wide
```

Проверьте:

- pool имеет свободный адрес;
- Service типа LoadBalancer;
- нет конфликта с VIP/DHCP;
- клиент и узлы в подходящей L2-сети;
- Cilium agents Ready;
- нет второго компонента, назначающего тот же IP.

## Gateway отвечает 404 или 503

- **404**: проверьте hostname, HTTPRoute, parentRef, listener и Accepted/ResolvedRefs.
- **503**: проверьте endpoints Service и readiness Pod'ов.
- **таймаут**: проверьте маршрут до LB IP и сеть до Envoy.

```bash
kubectl -n demo describe httproute web
kubectl -n demo get endpoints web
kubectl -n envoy-gateway-system get pods,svc
kubectl -n gateway describe gateway main
```

## PVC Pending или ошибка монтирования

```bash
kubectl describe pvc -n <NAMESPACE> <PVC>
kubectl describe pod -n <NAMESPACE> <POD>
kubectl -n kube-system get pods | grep csi-nfs
```

Проверьте StorageClass, server/share, доступность NFS, права export, `insecure`, `fsid=0`, DNS и сетевой порт NFS.

## Команды, которые стоит сохранить

```bash
# Общая картина
kubectl get nodes -o wide
kubectl get pods -A -o wide
kubectl get events -A --sort-by=.lastTimestamp

# Подробности объекта
kubectl get <KIND> <NAME> -n <NAMESPACE> -o yaml
kubectl describe <KIND> <NAME> -n <NAMESPACE>

# Журналы
kubectl logs <POD> -n <NAMESPACE> --tail=200
kubectl logs <POD> -n <NAMESPACE> --previous

# Узел
journalctl -u kubelet -n 200 --no-pager
systemctl status containerd kubelet
sudo crictl ps
```

## Проверьте себя

- Почему перезапуск не является первым шагом диагностики?
- Как по симптому «404 от Gateway» понять, что проблема не в Pod'ах?
- Чем отличаются данные для `PVC Pending` и для ошибки монтирования?
- Почему важно менять только одну вещь за раз?
- Что обязательно удалить из вывода перед публикацией?

<details>
<summary>Показать ответы</summary>

- **Перезапуск.** Он стирает улики: логи и состояние, по которым можно найти причину, и не устраняет её.
- **404.** Значит, запрос дошёл до Envoy, но не совпал с маршрутом; Pod'ы могли вообще не участвовать.
- **PVC и монтирование.** При `Pending` смотрят `describe pvc` и логи CSI controller, при ошибке монтирования — события Pod'а и логи node plugin на узле.
- **Одна вещь.** Иначе непонятно, какое изменение помогло или навредило.
- **Перед публикацией.** Токены, `admin.conf`, приватные ключи, пароли и cookie.
</details>

## Перед отправкой диагностики

Удалите:

- token и certificate-key;
- admin.conf и kubeconfig;
- TLS private keys;
- API tokens;
- пароли и cookies;
- чувствительные IP и имена, если требуется.

Оставьте версии, имена задач, события и обезличенные ошибки — без них помощь будет гаданием.
