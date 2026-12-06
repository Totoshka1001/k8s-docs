---
title: Обновление Cilium, kube-vip, Envoy Gateway и NFS CSI
description: Как обновлять дополнения кластера через версии в group_vars, Helm, CRD и проверки после каждого шага.
---

Кластер состоит не только из Kubernetes: сеть даёт Cilium, адрес API — kube-vip, вход HTTP(S) — Envoy Gateway, тома — NFS CSI. У каждого компонента свой цикл версий, и обновлять их нужно отдельно от kubeadm.

:::note[В этой главе]
**Нужно знать:** что делают Cilium, kube-vip, Envoy Gateway и NFS CSI.
**Узнаете:** где задаются версии, почему роль можно перезапускать безопасно, чем опасны CRD и в каком порядке обновлять дополнения вместе с Kubernetes.
**Важно:** версии в репозитории — не рекомендация обновиться, а описание выбранного состояния. Перед изменением читайте release notes компонента.
:::

## Общая модель

Все версии лежат в `ansible/group_vars/all.yml`:

```yaml
cilium_version: "1.20.4"
kube_vip_version: "v1.3.1"
envoy_gateway_version: "1.10.0"
nfs_csi_chart_version: "4.13.6"
```

Роли устроены одинаково: `kubernetes.core.helm` с `chart_version: "{{ ... }}"`. Это `helm upgrade --install` с фиксированными значениями из роли. Отсюда два следствия:

- повторный запуск с той же версией ничего не меняет — роль идемпотентна;
- значения, заданные вручную через `helm upgrade --set`, будут перезаписаны при следующем запуске роли. Источник истины — `group_vars/all.yml` и шаблоны роли.

Поэтому обновление компонента выглядит так:

1. Прочитать release notes и проверить совместимость.
2. Убедиться, что нужная версия чарта реально существует.
3. Изменить одну переменную.
4. Запустить роль с её тегом.
5. Проверить состояние.

Проверить чарт до изменения переменной:

```bash
helm show chart oci://quay.io/cilium/charts/cilium --version 1.21.0
helm show chart oci://docker.io/envoyproxy/gateway-helm --version 1.11.0
```

Если версии нет, команда завершится ошибкой — это дешевле, чем неудачный `helm upgrade` в кластере.

Текущее состояние релизов:

```bash
helm list -A
helm history cilium -n kube-system
helm get values cilium -n kube-system
```

`helm list -A` показывает `CHART` и `APP VERSION`: именно по ним видно, что установлено фактически, а не что написано в репозитории.

## Порядок при обновлении Kubernetes

Если вы одновременно переходите на новый минор Kubernetes, порядок такой:

| Компонент | Когда | Почему |
|---|---|---|
| Cilium | до Kubernetes: с 1.37 работает только ветка 1.21, а она поддерживает и 1.36 | CNI и замена kube-proxy должны быть совместимы с новой версией API |
| Kubernetes | по главе [«Переход на следующую минорную версию»](/operations/upgrade-minor/) | основной шаг |
| kube-vip | до или после, по одной control-plane | зависит только от API и образа |
| Envoy Gateway | после Kubernetes | контроллер работает с Gateway API и CRD |
| NFS CSI | после Kubernetes | драйвер CSI чувствителен к версии API storage |

Не обновляйте всё сразу: при проблеме вы не поймёте, какой компонент её вызвал.

## Cilium

### Матрица совместимости

У Cilium нет одной «таблицы на все версии»: для каждой ветки своя страница, и её обновляют с каждым релизом. Ищите её по адресу `https://docs.cilium.io/en/v1.<ветка>/network/kubernetes/compatibility/` — например [для 1.20](https://docs.cilium.io/en/v1.20/network/kubernetes/compatibility/) и [для 1.21](https://docs.cilium.io/en/v1.21/network/kubernetes/compatibility/). В строке таблицы перечислены версии Kubernetes, с которыми эта ветка Cilium **проходила e2e-тесты**. Версии вне списка формально не запрещены, но и не гарантированы: их совместимость зависит от того, что Kubernetes сохранил обратную совместимость.

Что это даёт для проекта:

| Ветка Cilium | Протестирована с Kubernetes | Годится для 1.36 | Годится для 1.37 |
|---|---|---|---|
| 1.19 | 1.32 – 1.35 | нет | нет |
| 1.20 | 1.33 – 1.36 | **да** (текущее состояние) | нет |
| 1.21 | 1.34 – 1.37 | да | **да** |

Отсюда два вывода:

- связка «Kubernetes 1.36.5 + Cilium 1.20.4», которая сейчас в репозитории, — в матрице;
- для Kubernetes 1.37 ветка 1.20 уже не подходит, нужна 1.21. Значит, Cilium обновляют **до** перехода на 1.37, пока кластер ещё на 1.36: 1.21 с 1.36 тоже протестирована.

Ветку 1.21 на момент написания ещё выпускают: проверьте на [странице релизов](https://github.com/cilium/cilium/releases), что она уже GA, и возьмите последний патч.

Ещё два правила из [официального upgrade guide](https://docs.cilium.io/en/stable/operations/upgrade/):

- **только на следующий минор**: 1.20 → 1.21, а не 1.19 → 1.21. Тестируется только путь между соседними ветками, откат — тоже;
- **сначала последний патч текущей ветки**: с 1.20.4 на 1.20.5, и только потом на 1.21.0. Тогда откат вернёт вас на рабочую версию, а не на промежуточную.

Версию в репозитории проверяйте не по памяти, а по факту:

```bash
helm list -n kube-system | grep cilium
kubectl -n kube-system get ds cilium \
  -o jsonpath='{.spec.template.spec.containers[0].image}{"\n"}'
```

```text
cilium    kube-system   1    2026-11-02 10:14:03.123456 +0300 MSK    deployed    cilium-1.20.4    1.20.4
quay.io/cilium/cilium:v1.20.4
```

### План обновления 1.20.x → 1.21.x

Ниже — порядок шагов. Pre-flight можно пропустить только если вы точно знаете, зачем: он ловит проблемы до rolling-обновления.

**Шаг 0. Поднять текущую ветку до последнего патча.** Меняете только патч, например `cilium_version: "1.20.5"`, запускаете `ansible-playbook site.yml --tags cilium` и проверяете кластер. Это отдельное обновление, не совмещайте его с переходом на 1.21.

**Шаг 1. Прочитать 1.21 Upgrade Notes.** Не весь changelog, а раздел `Action Required` — там перечислено то, что сломается молча. Для 1.21 важны три пункта:

- агент **не стартует**, если в ядре нет BTF. Проверьте на каждой ноде:
  ```bash
  ls -l /sys/kernel/btf/vmlinux
  ```
  Файл должен существовать. Если его нет — обновление ядра обязательно до обновления Cilium.
- `ClusterNetworkPolicy` теперь включён по умолчанию, и агент ждёт его CRD. Проект не выставляет `operator.skipCRDCreation`, поэтому CRD создаст оператор — дополнительных действий не нужно.
- mutual authentication удалён. Если он где-то включался, конфигурацию надо убрать до обновления.

**Шаг 2. Сохранить текущие values.** Пригодится для сравнения после обновления и для отката:

```bash
helm get values cilium -n kube-system -o yaml > ~/cilium-values-before.yaml
```

Файл не подставляйте в `helm upgrade` через `--reuse-values`: при смене минора этот флаг запрещён, потому что игнорирует новые значения чарта. Роль и так передаёт полный набор values из `group_vars` и шаблона.

**Шаг 3. Pre-flight.** Он заранее скачивает новый образ на все ноды и проверяет существующие `CiliumNetworkPolicy`. Без него во время rolling-обновления возможны `ErrImagePull` и падение агентов на невалидной политике.

```bash
helm template cilium oci://quay.io/cilium/charts/cilium \
  --version 1.21.0 \
  --namespace kube-system \
  --set preflight.enabled=true \
  --set agent=false \
  --set operator.enabled=false \
  --set k8sServiceHost=192.168.1.50 \
  --set k8sServicePort=6443 \
  > /tmp/cilium-preflight.yaml

kubectl create -f /tmp/cilium-preflight.yaml
```

`k8sServiceHost` — адрес VIP из `kube_vip_address` в вашем `group_vars`. В проекте нет kube-proxy (`kubeProxyReplacement: "true"`), поэтому без этих двух значений pre-flight не найдёт API-сервер и завершится ошибкой.

Дождитесь готовности обоих объектов:

```bash
kubectl -n kube-system get ds | grep -E 'NAME|cilium'
kubectl -n kube-system get deploy cilium-pre-flight-check
```

```text
NAME                      DESIRED   CURRENT   READY   UP-TO-DATE   AVAILABLE
cilium                    4         4         4       4            4
cilium-pre-flight-check   4         4         4       4            4

NAME                      READY   UP-TO-DATE   AVAILABLE   AGE
cilium-pre-flight-check   1/1     1            1           2m
```

Число `READY` у DaemonSet pre-flight должно совпасть с числом Pod'ов Cilium. Если Deployment показывает `0/1`, посмотрите, что именно невалидно, и исправьте это до обновления:

```bash
kubectl -n kube-system logs deploy/cilium-pre-flight-check -c cnp-validator
```

В логах будет имя конкретной политики и поле, которое не проходит схему, — например `spec.labels in body must be of type object`.

:::note[CRD обновлять вручную не нужно]
У чарта Cilium нет каталога `crds/` — `helm show crds` на него вернёт пустоту. CRD при старте новой версии применяют сам агент и оператор, поэтому официальный upgrade guide Cilium не содержит отдельного шага про CRD. Это отличие от Envoy Gateway, где CRD обновляют отдельной командой до контроллера.
:::

**Шаг 4. Обновить сам Cilium.** Одна строка в `ansible/group_vars/all.yml`:

```yaml
cilium_version: "1.21.0"
```

```bash
ansible-playbook site.yml --tags cilium
```

Роль выполнит `helm upgrade`, применит `CiliumLoadBalancerIPPool` и `CiliumL2AnnouncementPolicy`, дождётся `Running` у Pod'ов и `Ready` у всех нод. Агенты заменяются по одному узлу: Pod'ы на узле сохраняют сеть, но соединения, идущие через L7-прокси (политики L7, Gateway API), на время замены могут оборваться.

**Шаг 5. Проверить результат.**

```bash
helm list -n kube-system | grep cilium
kubectl -n kube-system get pods -l k8s-app=cilium -o wide
kubectl -n kube-system get pods -l name=cilium-operator
kubectl get nodes
kubectl get ciliumloadbalancerippool,ciliuml2announcementpolicy
```

Что должно быть: в `helm list` новый `CHART` (`cilium-1.21.0`), все Pod'ы Cilium `Running`, операторы `2/2`, все ноды `Ready`, пул и политика на месте. Затем — прикладная проверка: поднять тестовый Pod и обратиться к сервису через LoadBalancer-адрес из `cilium_lb_ip_pool`. `Running` у Pod'ов не доказывает, что datapath работает.

**Шаг 6. Удалить pre-flight.**

```bash
kubectl delete -f /tmp/cilium-preflight.yaml
```

### Откат

```bash
helm rollback cilium -n kube-system
```

Если проблема в конкретном rollout, документация Cilium предлагает более точечный вариант:

```bash
kubectl rollout undo daemonset/cilium -n kube-system
```

Откат допустим только на соседнюю версию и только если новые возможности 1.21 ещё не использовались: созданные ресурсы новых типов и включённые новые опции переживут откат контроллера и могут его сломать. Прочитайте `Version Specific Notes` той ветки, с которой уходите.

:::caution[Частая ошибка]
Обновить Cilium «на всякий случай» вместе с Kubernetes, не открыв матрицу. Несовместимая пара не ломается сразу: ноды уходят в `NotReady` или перестают выдаваться LoadBalancer-адреса уже после окна обслуживания, когда откатывать дороже всего.
:::

## kube-vip

kube-vip не чарт, а **static Pod** на каждой control-plane. Роль `kube-vip` скачивает образ через `ctr`, генерирует манифест `kube-vip manifest pod` и кладёт его в `/etc/kubernetes/manifests/kube-vip.yaml` — но только если содержимое отличается от текущего (в выводе будет `MANIFEST_UPDATED` или `MANIFEST_UNCHANGED`).

Обновление:

```yaml
kube_vip_version: "v1.4.0"
```

По одной control-plane:

```bash
ansible-playbook site.yml --tags kubevip --limit k8s-cp-1
```

Порядок важен: kube-vip держит VIP и участвует в выборах лидера. При пересоздании Pod'а на текущем лидере VIP переезжает на другую control-plane — это короткий перерыв в доступе к API через VIP. Клиенты, которые в этот момент пишут в API, могут получить ошибку соединения.

Проверка на ноде:

```bash
kubectl -n kube-system get pods | grep kube-vip
curl -sk https://<VIP>:6443/healthz
```

Пример:

```text
kube-vip-k8s-cp-1   1/1   Running   0   3m
ok
```

Версию образа видно в описании Pod'а:

```bash
kubectl -n kube-system get pod kube-vip-k8s-cp-1 \
  -o jsonpath='{.spec.containers[0].image}'
```

```text
ghcr.io/kube-vip/kube-vip:v1.4.0
```

### RBAC

Права kube-vip создаёт роль `kubeadm-init` (тег `init`), а не роль `kube-vip`. Если release notes требуют новых разрешений, примените тег:

```bash
ansible-playbook site.yml --tags init
```

Это безопасно: `kubeadm init` пропускается, если `/etc/kubernetes/admin.conf` уже существует, а RBAC применяется заново. Побочный эффект — перевыпуск join-артефактов в `inventory/.join`, что для уже собранного кластера безвредно.

## Envoy Gateway

Обновляется как чарт:

```yaml
envoy_gateway_version: "1.11.0"
```

```bash
ansible-playbook site.yml --tags gateway
```

Роль ставит чарт, применяет `EnvoyProxy`, `GatewayClass`, namespace `gateway`, TLS Secret и Gateway, затем ждёт доступный Deployment контроллера и `Accepted=True` у GatewayClass.

### CRD обновляются отдельно

Документация Envoy Gateway прямо предупреждает: CRD нужно обновить вручную — **до** обновления самого контроллера. Иначе новый контроллер не найдёт нужные версии CRD и не сможет согласовать существующие ресурсы.

CRD живут в отдельном чарте `gateway-crds-helm`: в `gateway-helm` он подключён как зависимость, а `helm upgrade` CRD из зависимостей не обновляет. У самого `gateway-helm` каталога `crds/` нет, поэтому `helm show crds` на него вернёт пустоту — не используйте этот приём. Официальная команда обновляет оба набора CRD (Gateway API и Envoy Gateway) одним вызовом:

```bash
helm template eg-crds oci://docker.io/envoyproxy/gateway-crds-helm \
  --version 1.11.0 \
  --set crds.gatewayAPI.enabled=true \
  --set crds.envoyGateway.enabled=true \
  | kubectl apply --force-conflicts --server-side -f -
```

`--force-conflicts` нужен, потому что поля CRD ранее принадлежали Helm, и server-side apply должен перехватить у него управление.

CRD самого Gateway API входят в ту же команду (`crds.gatewayAPI.enabled=true`), отдельно обновлять их не нужно. Исключение — release notes, требующие Gateway API новее версии, вложенной в релиз Envoy Gateway (например, v1.6). Тогда сначала примените нужную версию из релиза Gateway API:

```bash
kubectl apply --server-side -f \
  https://github.com/kubernetes-sigs/gateway-api/releases/download/v1.6.0/standard-install.yaml
```

Точную версию и канал (standard или experimental) берите из release notes, а не из этой главы: они меняются от релиза к релизу.

### Проверка

```bash
helm list -n envoy-gateway-system
kubectl -n envoy-gateway-system get pods
kubectl get gatewayclass envoy-gateway
kubectl -n gateway get gateway main
kubectl -n gateway get httproute -A
```

Ожидаемо: контроллер и две реплики Envoy в `Running`, GatewayClass `ACCEPTED=True`, Gateway `PROGRAMMED=True` с непустым адресом. Затем проверьте реальный запрос:

```bash
curl -vk --resolve demo.apps.example.com:443:<EXTERNAL-IP> \
  https://demo.apps.example.com/
```

Пустой `ADDRESS` после обновления — типичный признак того, что CRD не обновились или контроллер не смог согласовать `Gateway`.

### Откат

```bash
helm rollback envoy-gateway -n envoy-gateway-system
```

Помните, что CRD откатом не возвращаются: если новая версия CRD добавила поля, старый контроллер их просто проигнорирует, но удаление CRD уничтожит ресурсы Gateway API.

## NFS CSI

```yaml
nfs_csi_chart_version: "4.14.0"
```

```bash
ansible-playbook site.yml --tags nfs-csi
```

Роль обновляет Helm-репозиторий `csi-driver-nfs`, ставит чарт с двумя репликами контроллера и anti-affinity, затем применяет `StorageClass nfs-csi`.

### Что важно знать

- Репозиторий чарта указывает на ветку `master`, поэтому роль использует `update_repo_cache: true` — без этого новая версия чарта не будет видна.
- `wait_timeout: 600` выставлен специально: образы с `registry.k8s.io` на свежих ВМ качаются дольше стандартных пяти минут.
- `parameters` у StorageClass неизменяемы. Если изменить `nfs_server_ip` или `nfs_share_path`, роль **удалит** StorageClass и создаст заново. Существующие PV и PVC при этом продолжают работать, но новые заявки до пересоздания класса останутся `Pending`.
- Само обновление версии чарта StorageClass не пересоздаёт.

Проверка:

```bash
helm list -n kube-system | grep csi-driver-nfs
kubectl -n kube-system get pods | grep csi-nfs
kubectl get storageclass nfs-csi
```

```text
NAME                   PROVISIONER            RECLAIMPOLICY   VOLUMEBINDINGMODE
nfs-csi (default)      nfs.csi.k8s.io         Retain          Immediate
```

Проверьте, что драйвер действительно работает, а не просто запущен — создайте тестовую заявку:

```bash
kubectl apply -f - <<'EOF'
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: csi-upgrade-check
spec:
  storageClassName: nfs-csi
  accessModes: ["ReadWriteMany"]
  resources:
    requests:
      storage: 100Mi
EOF

kubectl get pvc csi-upgrade-check
```

`STATUS` должен стать `Bound`. После проверки удалите PVC. Класс использует `Retain`, поэтому PV в состоянии `Released` и каталог на NFS останутся — уберите их вручную, если тестовые данные не нужны.

:::caution[Частая ошибка]
Обновлять NFS CSI, не проверив свободное место и доступность NFS-сервера. Драйвер установится и будет `Running`, но новые тома останутся `Pending`, и причина будет не в версии чарта, а в сети или экспорте.
:::

## Проверка после любого обновления дополнения

```bash
helm list -A
kubectl get nodes
kubectl -n kube-system get pods
kubectl -n gateway get gateway main
kubectl get pvc -A
```

Затем — прикладная проверка: открыть приложение через Gateway и записать файл в том. Состояние Pod'ов само по себе не доказывает, что сеть и хранилище работают.

## Проверьте себя

- Где задаётся версия каждого дополнения?
- Почему повторный запуск роли с той же версией ничего не меняет?
- Зачем нужен pre-flight перед обновлением Cilium?
- Почему CRD Envoy Gateway обновляют вручную до контроллера, а у Cilium такого шага нет?
- Почему kube-vip обновляют по одной control-plane?
- Что произойдёт со StorageClass при изменении `nfs_server_ip`?
- Какое дополнение обновляют до Kubernetes и почему?

<details>
<summary>Показать ответы</summary>

- **Версии.** В `ansible/group_vars/all.yml`: `cilium_version`, `kube_vip_version`, `envoy_gateway_version`, `nfs_csi_chart_version`.
- **Идемпотентность.** Роль вызывает `helm upgrade --install` с фиксированными значениями; при той же версии и тех же values изменений нет.
- **Pre-flight.** Он заранее скачивает новый образ и проверяет политики, чтобы во время rolling-обновления не было `ErrImagePull` и невалидных NetworkPolicy.
- **CRD.** `helm upgrade` не обновляет CRD: у Envoy Gateway они живут в отдельном чарте-зависимости и применяются вручную до контроллера. У Cilium каталога `crds/` в чарте нет — CRD при старте новой версии обновляют сам агент и оператор.
- **kube-vip.** Он держит VIP: пересоздание Pod'а перемещает адрес, поэтому ноды обновляют последовательно, сохраняя кворум и доступ к API.
- **StorageClass.** Роль удалит и создаст его заново, так как `parameters` неизменяемы; существующие PV продолжат работать, новые PVC до пересоздания будут `Pending`.
- **Cilium.** Сейчас 1.20 протестирован с 1.33–1.36, а с 1.37 — только 1.21. Поэтому сначала Cilium 1.21 на Kubernetes 1.36, потом Kubernetes 1.37.
</details>
