---
title: Настройка переменных
description: Безопасный пример terraform.tfvars, версии Ansible, адресация и источники значений.
---

Конфигурация разделена на два слоя: параметры инфраструктуры в Terraform и версии/параметры кластера в Ansible. Сначала заполняют Terraform, потому что его шаблоны передают часть значений в Ansible.

:::note[В этой главе]
**Нужно знать:** что такое IP-адрес, CIDR и SSH-ключ.
**Узнаете:** какие значения задавать перед первым запуском, как проверить схему адресации и где лежит каждый параметр.
:::

:::caution[Как читать значения в этой главе]
Все адреса и имена ниже — **учебный пример**, а не значения из репозитория. Фактические значения берите из своего `terraform/terraform.tfvars` и `ansible/group_vars/all.yml`: в текущем снимке проекта, например, пул LoadBalancer задан одним адресом `/32`, а VIP приходит из Terraform. Если пример и файл расходятся, прав файл.
:::

## Скопируйте пример

Из корня репозитория:

```bash
cp terraform.tfvars.example terraform/terraform.tfvars
```

Terraform будет читать именно `terraform/terraform.tfvars`, когда вы запускаете команды из `terraform/`.

## Учебный пример tfvars

Значения ниже иллюстрируют структуру, а не готовую настройку вашей сети:

```hcl title="terraform/terraform.tfvars"
# Proxmox API
proxmox_api_url      = "https://192.168.1.10:8006/api2/json"
proxmox_node         = "pve"
proxmox_tls_insecure = true # только для self-signed API в учебной сети

# Существующий шаблон РЕД ОС 8
template_vm_id = 9000

# Хранилище и сеть Proxmox
vm_datastore = "local-lvm"
vm_bridge    = "vmbr0"

# Адресация
vm_ip_prefix       = "192.168.1."
vm_gateway         = "192.168.1.1"
vm_dns             = ["192.168.1.1"]
vm_domain          = "lab.home"
vm_netmask_bits    = 24
vm_cp_ip_start     = 31
vm_worker_ip_start = 41

# Узлы
control_plane_count = 3
worker_count        = 2

# Ресурсы control-plane
vm_cp_cores     = 2
vm_cp_memory_mb = 4096
vm_cp_disk_gb   = 40

# Ресурсы workers
vm_worker_cores     = 4
vm_worker_memory_mb = 8192
vm_worker_disk_gb   = 60

# Имена ВМ, hostname и inventory
vm_cp_name_prefix     = "k8s-cp"
vm_worker_name_prefix = "k8s-worker"

# VIP API: не входит в LB pool
kube_vip_address = "192.168.1.60"

# Пользователь из шаблона
vm_cloud_init_user = "admkub"

# Только открытый ключ
ssh_public_key       = "ssh-rsa AAAA... toto@control"
ssh_private_key_path = "~/.ssh/id_rsa"
```

Токен Proxmox в пример не включён. Передайте его через окружение:

```bash
export PROXMOX_VE_API_TOKEN='<user>@pve!<token-id>=<secret>'
```

## Разберите схему адресации

При значениях из примера Terraform получит:

```text
k8s-cp-1      192.168.1.31
k8s-cp-2      192.168.1.32
k8s-cp-3      192.168.1.33
k8s-worker-1  192.168.1.41
k8s-worker-2  192.168.1.42
VIP           192.168.1.60
```

`vm_ip_prefix` — текстовая строка, поэтому после неё должен корректно получаться IPv4-адрес. `vm_cp_ip_start` и `vm_worker_ip_start` — последние октеты, а не целые адреса.

Диапазоны не должны пересекаться. Проверьте последний адрес:

```text
worker start + worker count - 1
```

Например, `.41 + 2 - 1 = .42`.

:::note[Значения по умолчанию и пример не обязаны совпадать]
В `variables.tf` начальные октеты по умолчанию отличаются от чисел, которые могут быть в примере tfvars. Реальную схему задаёт ваш файл, а не предположение по README.
:::

## Не копируйте TLS insecure без причины

`proxmox_tls_insecure = true` отключает проверку сертификата API Proxmox. Это удобно для self-signed лаборатории, но подвержено подмене сервера.

Варианты надёжнее:

- установить доверенный сертификат на Proxmox;
- настроить доверие к вашему CA;
- оставить `false`, если цепочка уже проверяется.

Тот же принцип относится к `curl -k` и HTTP registry.

## Проверьте имена и пользователя

Имя формируется как `<prefix>-<номер>` и используется в Proxmox, hostname и inventory. Изменение префикса на существующем стенде — не косметическая операция.

`vm_cloud_init_user` должен совпадать с пользователем, которого шаблон сможет создать через cloud-init и которому гарантирован passwordless sudo. Значение по умолчанию в переменной может отличаться от вашего шаблона; задайте его явно.

## Проверьте версии в Ansible

Статические значения находятся в `ansible/group_vars/all.yml`:

```yaml
k8s_minor_version: "1.36"
k8s_version: "1.36.5"
cilium_version: "1.20.4"
kube_vip_version: "v1.3.1"
envoy_gateway_version: "1.10.0"
nfs_csi_chart_version: "4.13.6"
```

Перед новым прогоном сверьте:

```bash
dnf list available 'kubernetes1.36*'
helm show chart oci://quay.io/cilium/charts/cilium --version 1.20.4
helm show chart oci://docker.io/envoyproxy/gateway-helm --version 1.10.0
```

Проверки Helm выполняют на контроллере с доступом в интернет. Не обновляйте версии независимо друг от друга без матрицы совместимости.

## Сеть кластера и LB pool

В `ansible/group_vars/all.yml` также задаются:

```yaml
pod_network_cidr: "10.244.0.0/16"
cilium_lb_ip_pool: "192.168.1.200/29"
```

Ваш pool должен быть отличен от VIP API. Для одного адреса подходит `/32`, например:

```yaml
cilium_lb_ip_pool: "192.168.1.200/32"
```

Выберите адреса, которых нет в DHCP и которые маршрутизируются до клиентов.

## Registry containerd

Список:

```yaml
containerd_insecure_registries:
  - registry.example.com
```

означает HTTP-доступ к указанному registry. Не добавляйте сюда публичные HTTPS registry «на всякий случай». Если registry не используется, список должен соответствовать реальной схеме вашей инфраструктуры; изменение поведения выполняйте после чтения роли `containerd`.

## Gateway и TLS

Пример параметров:

```yaml
gateway_namespace: "gateway"
gateway_https_enabled: true
gateway_tls_secret_name: "wildcard-tls"
gateway_tls_secret_cert: ""
gateway_tls_secret_key: ""
gateway_tls_selfsigned_common_name: "*.apps.example.com"
```

- `true` добавляет HTTPS listener и требует TLS Secret.
- Оба пустых cert/key заставляют роль создать самоподписанный сертификат.
- Для собственного сертификата заполните оба значения.
- Домен сертификата должен соответствовать вашим HTTPRoute.

Для первого знакомства можно использовать HTTP и сосредоточиться на маршрутизации.

## NFS

Заполните реальные значения существующего сервера:

```yaml
nfs_server_ip: "192.168.1.23"
nfs_share_path: "/data/nfs/k8s"
```

Не указывайте несуществующий путь и не путайте путь экспорта с локальным каталогом на узле. Если NFS ещё не готов, сначала разверните кластер и вернитесь к роли позже.

## Что генерирует Terraform

После apply появятся:

```text
ansible/inventory/hosts.ini
ansible/inventory/group_vars/all.yml
```

Второй файл содержит `kube_vip_address`, `vm_dns` и `vm_domain` из tfvars. Его не редактируют вручную.

Проверить значение можно через Ansible:

```bash
cd ansible
ansible localhost -c local -m debug -a 'var=kube_vip_address'
```

## Проверьте себя

- Почему значения сначала задают в Terraform, а потом в Ansible?
- Чем `vm_cp_ip_start` отличается от полного IP-адреса?
- Почему VIP API и пул LoadBalancer не должны пересекаться?
- Что произойдёт, если статический адрес попадёт в DHCP-диапазон?
- Почему сгенерированный `inventory/group_vars/all.yml` не редактируют?

<details>
<summary>Показать ответы</summary>

- **Порядок слоёв.** Terraform генерирует `hosts.ini` и `group_vars/all.yml`, из которых Ansible берёт VIP, DNS и domain.
- **`vm_cp_ip_start`.** Это последний октет; полный адрес собирается из `vm_ip_prefix`, октета и маски.
- **VIP и пул.** VIP ведёт к API на 6443, адрес пула — к приложению; совпадение сломает одну из функций.
- **DHCP.** Роутер может выдать тот же адрес другой машине, и начнётся конфликт адресов.
- **Сгенерированный файл.** Его перезапишет следующий `terraform apply`; менять нужно tfvars или шаблон.
</details>

## Итоговая проверка конфигурации

- [ ] tfvars находится в `terraform/`, а не только в корне.
- [ ] Секрет токена передан через окружение.
- [ ] Все IP, DNS и CIDR не пересекаются.
- [ ] VIP отличается от LB pool.
- [ ] `vm_cloud_init_user` соответствует шаблону.
- [ ] Открытый ключ соответствует закрытому на контроллере.
- [ ] Версии доступны в репозиториях и registry.
- [ ] NFS значения реальны или роль отложена.
- [ ] TLS понятен: HTTP, самоподписанный или собственный сертификат.

Дальше — [последовательность развёртывания](/deployment/run/).
