---
title: Helm и установка дополнений
description: Charts, releases, values, OCI, пин версий и роль Helm в Ansible.
---

**Helm** — пакетный менеджер для Kubernetes. Он помогает установить набор связанных ресурсов как одно приложение с настраиваемыми параметрами.

:::note[В этой главе]
**Нужно знать:** что такое манифест и namespace.
**Узнаете:** чем chart отличается от release, что такое values и CRD, зачем версии фиксируют и как Ansible вызывает Helm.
:::

## Что такое chart и release

**Chart** — пакет с шаблонами Kubernetes-ресурсов, значениями по умолчанию и метаданными.

**Release** — установленный экземпляр chart с собственным именем и набором values.

```text
Chart cilium версии 1.20.4
  + values проекта
  + namespace kube-system
  = release cilium
```

**Values** переопределяют параметры chart: число реплик, функции, адреса и другие настройки.

Helm не заменяет Kubernetes API: в итоге ресурсы всё равно создаются в кластере.

## Зачем проекту Helm

Без Helm пришлось бы вручную поддерживать большие наборы манифестов Cilium, Envoy Gateway и NFS CSI.

Helm даёт:

- шаблоны, подготовленные авторами компонента;
- версии chart;
- настраиваемые values;
- информацию об установленных releases;
- штатные операции обновления.

Цена — нужно знать значения конкретного chart и следить за совместимостью. «Свежий chart» не означает автоматически «поддерживает мой Kubernetes».

## OCI registry

Cilium и Envoy Gateway устанавливаются из OCI-адресов:

```text
oci://quay.io/cilium/charts/cilium
oci://docker.io/envoyproxy/gateway-helm
```

**OCI** здесь — стандарт распространения артефактов через registry, похожий на хранение контейнерных образов. Chart в таком формате не обязан быть контейнером приложения.

Для NFS CSI используется классический Helm repository:

```text
https://raw.githubusercontent.com/kubernetes-csi/csi-driver-nfs/master/charts
```

Поэтому команды `helm show` и `helm search` для разных компонентов выглядят по-разному.

## Версии chart и приложения

Версия chart не всегда совпадает с версией самого приложения. В проекте переменные называются по назначению конкретного chart/компонента:

```yaml
cilium_version: "1.20.4"
envoy_gateway_version: "1.10.0"
nfs_csi_chart_version: "4.13.6"
```

Перед использованием проверяйте chart:

```bash
helm show chart oci://quay.io/cilium/charts/cilium --version 1.20.4
helm show chart oci://docker.io/envoyproxy/gateway-helm --version 1.10.0
helm show values oci://quay.io/cilium/charts/cilium --version 1.20.4
```

Для NFS CSI после добавления repository:

```bash
helm repo add csi-driver-nfs \
  https://raw.githubusercontent.com/kubernetes-csi/csi-driver-nfs/master/charts
helm repo update
helm search repo csi-driver-nfs/csi-driver-nfs --versions
```

`repo add` меняет локальную конфигурацию Helm, но не кластер.

## Как Ansible вызывает Helm

Роль использует `kubernetes.core.helm`:

```yaml
- name: Установить Cilium
  kubernetes.core.helm:
    name: cilium
    chart_ref: oci://quay.io/cilium/charts/cilium
    chart_version: "{{ cilium_version }}"
    release_namespace: kube-system
    wait: true
    kubeconfig: "{{ kubeconfig_path }}"
    values:
      operator:
        replicas: 2
```

Модуль запускается на контроллере и использует `admin.conf`. `wait: true` ждёт готовности ресурсов в пределах таймаута.

`bootstrap.sh` также устанавливает plugin `helm-diff`: модуль Ansible использует его для корректного сравнения желаемого и установленного состояния.

## Почему не все ресурсы входят в Helm values

После установки Cilium роль отдельно создаёт:

- `CiliumLoadBalancerIPPool`;
- `CiliumL2AnnouncementPolicy`.

После Envoy Gateway отдельно создаются:

- `EnvoyProxy`;
- `GatewayClass`;
- `Gateway`;
- TLS Secret.

Это ресурсы вашего стенда, а не просто внутренние детали установки chart. Их удобно хранить в явных Jinja2-шаблонах и применять через `kubernetes.core.k8s`.

Helm управляет release компонента, Ansible — всей последовательностью и связанными объектами.

## CRD

**CRD (CustomResourceDefinition)** добавляет Kubernetes собственный тип ресурса. Например, `CiliumLoadBalancerIPPool` и `Gateway` не являются встроенными базовыми объектами наподобие Pod.

Сначала CRD должен быть зарегистрирован, затем можно создавать ресурсы соответствующего `kind`.

В проекте:

- Cilium chart устанавливает CRD Cilium;
- Envoy Gateway chart с включённым `crds.enabled` устанавливает Gateway API CRDs и свои CRDs;
- роль ждёт появления нужного Cilium CRD перед созданием pool.

Отдельно устанавливать Gateway API CRDs перед текущим chart Envoy Gateway не нужно: это может создать конфликт владения и дублирование.

## Проверка releases

```bash
export KUBECONFIG="$PWD/inventory/.join/admin.conf"
helm list -A
helm status cilium -n kube-system
helm get values cilium -n kube-system
helm plugin list
```

`helm get values` показывает пользовательские values release. Для просмотра всех вычисленных значений есть отдельные флаги, но вывод может быть большим.

Пример `helm list -A`:

```text
NAME            NAMESPACE             REVISION   STATUS     CHART                  APP VERSION
cilium          kube-system           1          deployed   cilium-1.20.4          1.20.4
envoy-gateway   envoy-gateway-system  1          deployed   gateway-helm-1.10.0    1.10.0
```

`STATUS=deployed` — release установлен. `REVISION` растёт при каждом `helm upgrade`; `failed` в этом столбце — повод смотреть `helm status` и историю.

Сами ресурсы проверяют через kubectl:

```bash
kubectl get pods -n kube-system
kubectl get pods -n envoy-gateway-system
kubectl get crd | grep -E 'cilium|gateway'
```

## Обновление — отдельная процедура

Не меняйте версию chart и сразу запускайте playbook на production без чтения release notes. Проверьте:

- совместимость с Kubernetes;
- изменения CRD;
- deprecated values;
- требования к последовательному обновлению;
- возможность отката и резервные копии.

Helm release history не заменяет snapshot etcd или резервную копию данных.

## Попробуйте сами

Выполните `helm list -A`, `helm status cilium -n kube-system` и `helm get values cilium -n kube-system`. Сравните values проекта с тем, что описано в роли `cni-cilium`. Ничего не обновляйте и не удаляйте.

## Проверьте себя

- Чем chart отличается от release?
- Что такое values?
- Почему версия chart не всегда равна версии приложения?
- Зачем нужны CRD и почему важен порядок их установки?
- Почему наличие Helm не исключает отдельные YAML-шаблоны Ansible?

<details>
<summary>Показать ответы</summary>

- **Chart и release.** Chart — пакет шаблонов и значений по умолчанию, release — его установленный экземпляр с именем и вашими values.
- **Values.** Параметры, которые переопределяют настройки chart при установке.
- **Версии.** Chart и приложение версионируются отдельно: chart может обновиться без смены версии приложения и наоборот.
- **CRD.** Они добавляют новые типы ресурсов; без зарегистрированного CRD объект такого `kind` создать нельзя.
- **Отдельные YAML.** Ресурсы стенда (пул адресов, Gateway, TLS Secret) удобнее хранить явными шаблонами и применять через `kubernetes.core.k8s`, а не прятать в values чарта.
</details>
