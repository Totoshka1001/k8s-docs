---
title: Шпаргалка команд
description: Команды Terraform, Ansible, kubectl, Helm и Linux с пояснением, что они читают или изменяют.
---

Команды сгруппированы по назначению. Комментарии после `#` поясняют действие и не являются частью команды. Текст в угловых скобках, например `<NS>`, нужно заменить своим значением.

Перед изменяющими командами проверяйте текущий каталог, пользователя и kubeconfig.

## Флаги, которые встречаются в книге

| Флаг | Что делает |
|---|---|
| `-n <NS>` | выбрать namespace |
| `-A` | все namespace |
| `-o wide` | добавить колонки: IP, узел, версии |
| `-o yaml` | показать объект целиком, включая `status` |
| `-w` | следить за изменениями; остановка — Ctrl+C |
| `--tail=N` | последние N строк журнала |
| `--previous` | журнал предыдущего завершившегося контейнера |
| `-f <FILE>` | взять объекты из файла манифеста |
| `-p '<JSON>'` | применить точечный патч (`kubectl patch`) |
| `-k` | отключить проверку TLS-сертификата; только для лаборатории |
| `-v` | подробный вывод `curl`: адрес, заголовки, TLS |
| `--resolve host:port:ip` | подставить IP только для этого запроса, не меняя DNS |

## Контекст

```bash
hostname        # чтение: имя машины, на которой открыт терминал
whoami          # чтение: текущий пользователь
pwd             # чтение: текущий рабочий каталог
```

На контроллере из каталога `ansible`:

```bash
source ../.venv/bin/activate                    # изменение shell: активировать Python venv с Ansible
export KUBECONFIG="$PWD/inventory/.join/admin.conf"  # изменение shell: указать kubectl, какой kubeconfig использовать
```

## Terraform

Из `terraform/`:

```bash
terraform init              # подготовка: скачать провайдеры и создать .terraform, ВМ не создаёт
terraform fmt -check        # чтение: проверить форматирование .tf-файлов без изменения
terraform validate          # чтение: проверить синтаксис и внутреннюю согласованность конфигурации
terraform plan              # чтение: показать план изменений, не применяя его
terraform apply             # изменение: создать/обновить/удалить ресурсы после подтверждения
terraform output            # чтение: показать outputs, например адреса узлов и VIP
```

Не удаляйте `terraform.tfstate` для исправления ошибки: в нём хранится связь Terraform с уже созданными ресурсами.

## Ansible

Из `ansible/`:

```bash
ansible-inventory --graph                         # чтение: показать группы и узлы из inventory
ansible all -m ping                               # проверка: SSH, Python и доступность узлов для Ansible
ansible-playbook site.yml --list-tags             # чтение: показать доступные теги playbook
ansible-playbook site.yml --list-tasks            # чтение: показать задачи без их выполнения
ansible-playbook site.yml                         # изменение: выполнить весь сценарий настройки
ansible-playbook site.yml --tags bootstrap,init,join-worker  # изменение: подготовить и присоединить worker-узлы
```

Просмотр переменных:

```bash
ansible k8s-cp-1 -m debug -a 'var=kube_vip_address'       # чтение: показать VIP на конкретном узле
ansible localhost -c local -m debug -a 'var=cilium_version'  # чтение: показать версию Cilium на контроллере
```

## kubectl: чтение состояния

```bash
kubectl config current-context                  # чтение: показать активный контекст kubeconfig
kubectl get nodes -o wide                       # чтение: список узлов, статусы, IP и версии
kubectl get pods -A -o wide                     # чтение: все Pod'ы во всех namespace с узлами и IP
kubectl get svc -A                              # чтение: все Service и их типы/IP
kubectl get pv,pvc -A                           # чтение: тома и заявки на хранилище
kubectl get gatewayclass                        # чтение: классы Gateway и их статус
kubectl get events -A --sort-by=.lastTimestamp  # чтение: события кластера в хронологическом порядке
kubectl cluster-info                            # чтение: адреса API и основных сервисов кластера
```

Подробности по объектам:

```bash
kubectl describe node <NODE>                    # чтение: состояние, ресурсы, taints и события узла
kubectl describe pod -n <NS> <POD>              # чтение: состояние Pod'а, probes, события и причины ошибок
kubectl describe pvc -n <NS> <PVC>              # чтение: статус заявки на хранилище и события provisioner
kubectl describe gateway -n gateway main        # чтение: listeners, адреса и conditions Gateway
kubectl get <KIND> <NAME> -n <NS> -o yaml       # чтение: полный YAML объекта, включая status
```

## kubectl: журналы

```bash
kubectl logs -n <NS> <POD> --tail=100           # чтение: последние 100 строк текущего контейнера
kubectl logs -n <NS> <POD> --previous           # чтение: журнал предыдущего завершившегося контейнера
kubectl logs -n <NS> deployment/<NAME> --tail=100  # чтение: журнал одного из Pod'ов Deployment
```

## kubectl: изменение состояния

```bash
kubectl apply -f <FILE>                         # изменение: создать или обновить объекты из манифеста
kubectl delete -f <FILE>                        # изменение: удалить объекты, описанные в манифесте
kubectl scale deployment/<NAME> -n <NS> --replicas=3  # изменение: установить число реплик Deployment
kubectl rollout status deployment/<NAME> -n <NS>      # чтение: дождаться и показать статус обновления
kubectl rollout restart deployment/<NAME> -n <NS>     # изменение: пересоздать Pod'ы Deployment rolling restart
kubectl delete namespace <NS>                   # опасное изменение: удалить namespace и всё его содержимое
```

## Kubernetes API и системные компоненты

```bash
curl -vk https://<VIP>:6443/healthz             # проверка API через VIP; -k отключает проверку TLS, только для лаборатории
kubectl get nodes                               # чтение: краткий статус узлов
kubectl -n kube-system get pods -o wide         # чтение: системные Pod'ы control plane, Cilium, DNS и CSI
kubectl -n kube-system get ds                   # чтение: DaemonSet'ы; kube-proxy здесь быть не должно
```

На узле РЕД ОС:

```bash
systemctl status kubelet                        # чтение: состояние службы kubelet
journalctl -u kubelet -n 200 --no-pager         # чтение: последние 200 строк журнала kubelet
sudo crictl ps                                  # чтение: запущенные контейнеры через CRI
sudo crictl images                              # чтение: образы, скачанные containerd на узле
```

## Helm

```bash
helm list -A                                    # чтение: все Helm releases во всех namespace
helm status cilium -n kube-system               # чтение: состояние release Cilium
helm get values cilium -n kube-system           # чтение: пользовательские values release Cilium
helm plugin list                                # чтение: установленные Helm plugins, включая helm-diff
helm show chart oci://quay.io/cilium/charts/cilium --version <VERSION>  # чтение: метаданные chart из OCI registry
helm show values oci://quay.io/cilium/charts/cilium --version <VERSION> # чтение: доступные values chart
```

## Сеть и DNS на Linux

```bash
ip -brief address       # чтение: краткий список сетевых интерфейсов и IP
ip route                # чтение: таблицу маршрутов и default gateway
nmcli device show       # чтение: сетевые устройства и DNS от NetworkManager
resolvectl status       # чтение: состояние systemd-resolved и DNS
getent hosts <NAME>     # чтение: проверить разрешение имени через системный resolver
ss -lntup               # чтение: слушающие TCP/UDP-порты и процессы
curl -v <URL>           # проверка: HTTP-запрос с подробным выводом соединения
```

## Диск и память

```bash
free -h                 # чтение: память и swap в человекочитаемом виде
swapon --show           # чтение: активные swap-области; после настройки список должен быть пустым
lsblk                   # чтение: диски, разделы и LVM-структура
findmnt /               # чтение: устройство и тип файловой системы корня
df -h /                 # чтение: свободное место в корневой ФС
pvs                     # чтение: Physical Volumes LVM
lvs                     # чтение: Logical Volumes LVM
```

## NFS и хранилище

```bash
kubectl get storageclass nfs-csi                 # чтение: параметры StorageClass
kubectl describe storageclass nfs-csi            # чтение: provisioner, mountOptions и events StorageClass
kubectl get pv,pvc -A                            # чтение: все PV и PVC
kubectl describe pvc -n <NS> <PVC>               # чтение: почему PVC Pending или Bound
kubectl -n kube-system get pods | grep csi-nfs   # чтение: Pod'ы NFS CSI controller и node plugin
```

## Gateway и входящий трафик

```bash
kubectl get gatewayclass                              # чтение: GatewayClass и его Accepted status
kubectl -n gateway get gateway main                   # чтение: listeners и адрес Gateway
kubectl -n gateway describe gateway main              # чтение: подробные conditions Gateway
kubectl get httproute -A                              # чтение: все HTTPRoute
kubectl -n envoy-gateway-system get pods,svc -o wide  # чтение: Envoy controller, proxy Pod'ы и Service
curl -v -H 'Host: <HOSTNAME>' http://<EXTERNAL-IP>/   # проверка: запрос к Gateway с нужным Host без настройки DNS
```

## Правило безопасной диагностики

Сначала используйте команды чтения: `get`, `describe`, `logs`, `status`, `plan`. Затем меняйте одну настройку за раз и повторяйте ту же проверку, чтобы увидеть эффект.
