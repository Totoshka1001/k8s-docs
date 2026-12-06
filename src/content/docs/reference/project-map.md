---
title: Карта репозитория
description: Файлы, роли, переменные, сгенерированные артефакты и версии проекта k8s-proxmox-iac.
---

Эта страница помогает быстро найти, где живёт нужная настройка. Исходный проект — `k8s-proxmox-iac`; сайт не изменяет его файлы.

:::note[Как пользоваться картой]
Не читайте её целиком. Сначала найдите вопрос, на который ищете ответ: «где адреса?» — раздел Terraform, «где версии?» — `group_vars/all.yml`, «где порядок установки?» — теги `site.yml`. Ссылки на разборы — в конце страницы.
:::

## Дерево

```text
k8s-proxmox-iac/
├── README.md
├── SPEC.md
├── bootstrap.sh
├── terraform.tfvars.example
├── terraform/
│   ├── main.tf
│   ├── variables.tf
│   ├── outputs.tf
│   ├── inventory.tpl
│   ├── group_vars.tpl
│   └── terraform.tfvars          # локальный, не в Git
└── ansible/
    ├── ansible.cfg
    ├── requirements.yml
    ├── site.yml
    ├── group_vars/all.yml        # статические параметры
    ├── inventory/
    │   ├── hosts.ini             # генерирует Terraform
    │   ├── group_vars/all.yml    # генерирует Terraform
    │   └── .join/                # kubeconfig и join-артефакты
    └── roles/
        ├── common/
        ├── containerd/
        ├── kubeadm/
        ├── kube-vip/
        ├── kubeadm-init/
        ├── kubeadm-join-cp/
        ├── kubeadm-join-worker/
        ├── cni-cilium/
        ├── gateway-api/
        └── nfs-csi/
```

## Корневые файлы

| Файл | Назначение |
|---|---|
| `README.md` | Краткий запуск и эксплуатационные особенности |
| `SPEC.md` | Исходное ТЗ, требования и критерии приёмки |
| `bootstrap.sh` | Установка инструментов на контроллер Debian |
| `terraform.tfvars.example` | Безопасный шаблон локальной конфигурации |

При расхождении документации и поведения проверяйте исполняемый код ролей и Terraform.

## Terraform

| Файл | Что искать |
|---|---|
| `main.tf` | провайдеры, ресурсы ВМ, локальные имена/IP, cloud-init |
| `variables.tf` | типы, defaults, validation |
| `outputs.tf` | генерация inventory/group_vars и outputs |
| `inventory.tpl` | группы и SSH-параметры Ansible |
| `group_vars.tpl` | VIP, DNS и domain для Ansible |

Ключевые переменные:

- подключение: `proxmox_api_url`, `proxmox_node`, `proxmox_tls_insecure`;
- шаблон: `template_vm_id`, `vm_datastore`, `vm_bridge`;
- количество: `control_plane_count`, `worker_count`;
- ресурсы: `vm_cp_*`, `vm_worker_*`;
- сеть: `vm_ip_prefix`, `vm_gateway`, `vm_dns`, `vm_domain`, `vm_netmask_bits`;
- адресация: `vm_cp_ip_start`, `vm_worker_ip_start`, `kube_vip_address`;
- имена: `vm_cp_name_prefix`, `vm_worker_name_prefix`;
- доступ: `vm_cloud_init_user`, `ssh_public_key`, `ssh_private_key_path`.

## Ansible

### ansible.cfg

- inventory: `inventory/hosts.ini`;
- roles path: `roles`;
- `host_key_checking = False` — упрощение лаборатории;
- pipelining и ControlPersist для SSH;
- privilege escalation через `become`.

### requirements.yml

Коллекции:

- `community.general`;
- `ansible.posix`;
- `kubernetes.core`.

### group_vars/all.yml

Статические версии и параметры:

| Переменная | Назначение |
|---|---|
| `k8s_minor_version` | минорная версия RPM, например `1.36` |
| `k8s_version` | полная версия для kubeadm |
| `cilium_version` | версия Cilium chart |
| `kube_vip_version` | образ kube-vip |
| `envoy_gateway_version` | версия Gateway chart |
| `nfs_csi_chart_version` | версия NFS CSI chart |
| `pod_network_cidr` | CIDR Pod'ов |
| `cilium_lb_ip_pool` | пул LoadBalancer IP |
| `containerd_insecure_registries` | HTTP registry |
| `gateway_*` | namespace, HTTPS, TLS |
| `nfs_server_ip`, `nfs_share_path` | NFS backend |

### inventory/group_vars/all.yml

Генерируется из `terraform/group_vars.tpl` и содержит значения из tfvars. Не редактируйте вручную.

## Роли и порядок

| Роль | Основная функция |
|---|---|
| `common` | память, DNS, swap, sysctl, FORWARD, LVM, базовые пакеты |
| `containerd` | runtime, CNI plugins, SystemdCgroup, registry |
| `kubeadm` | пакеты Kubernetes, dnf exclude, автозапуск kubelet |
| `kube-vip` | static Pod для VIP API |
| `kubeadm-init` | первый control-plane, kubeconfig, RBAC, join-артефакты |
| `kubeadm-join-cp` | остальные control-plane |
| `kubeadm-join-worker` | workers |
| `cni-cilium` | Cilium, LB pool, L2 policy |
| `gateway-api` | Envoy Gateway, GatewayClass, Gateway, TLS |
| `nfs-csi` | драйвер и StorageClass |

Точки входа шаблонов:

- `common/templates/kubernetes-forward.service.j2`;
- `containerd/templates/hosts.toml.j2`;
- `kubeadm-init/templates/kube-vip-rbac.yaml.j2`;
- `cni-cilium/templates/cilium-lb-ip-pool.yaml.j2`;
- `cni-cilium/templates/cilium-l2-announcement-policy.yaml.j2`;
- `gateway-api/templates/*.j2`;
- `nfs-csi/templates/storageclass-nfs.yaml.j2`.

## Теги site.yml

| Тег | Что запускает |
|---|---|
| `bootstrap` | common, containerd, пакеты Kubernetes |
| `kubevip` | kube-vip |
| `init` | первая control-plane и перевыпуск join-артефактов |
| `join`, `join-cp` | остальные control-plane |
| `join`, `join-worker` | workers |
| `addons`, `cilium` | Cilium |
| `addons`, `gateway` | Envoy Gateway |
| `addons`, `nfs-csi` | NFS CSI |

## Генерируемые и секретные файлы

Не коммитьте и не редактируйте без понимания:

```text
terraform/terraform.tfvars
terraform/*.tfstate*
ansible/inventory/hosts.ini
ansible/inventory/group_vars/all.yml
ansible/inventory/.join/*
```

Последние два inventory-файла создаёт Terraform. `.join` создаётся ролями и содержит чувствительные данные.

## Версии как снимок проекта

Версии в учебнике соответствуют изученному состоянию `group_vars/all.yml`:

```text
Kubernetes 1.36.5
Cilium 1.20.4
kube-vip v1.3.1
Envoy Gateway 1.10.0
NFS CSI chart 4.13.6
```

Перед реальным запуском всегда сверяйте доступность и совместимость. Сайт не обновляет эти значения автоматически.

## Проверьте себя

- В каком файле искать версию Cilium?
- Где задаются адреса узлов и VIP?
- Почему `inventory/group_vars/all.yml` нельзя править вручную?
- Чем `group_vars/all.yml` в `ansible/` отличается от такого же файла в `inventory/`?
- Где искать порядок ролей и теги?

<details>
<summary>Показать ответы</summary>

- **Версия Cilium.** `ansible/group_vars/all.yml`, переменная `cilium_version`.
- **Адреса и VIP.** `terraform/variables.tf` и `terraform/terraform.tfvars`, а сгенерированные значения — в inventory.
- **Ручные правки.** Файл создаёт Terraform; следующий `apply` перезапишет изменения.
- **Два файла.** В `ansible/group_vars` — статические версии и параметры, в `inventory/group_vars` — сгенерированные Terraform VIP, DNS и domain.
- **Порядок и теги.** `ansible/site.yml` и таблица тегов на этой странице.
</details>
