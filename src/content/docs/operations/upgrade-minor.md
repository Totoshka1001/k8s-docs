---
title: Переход на следующую минорную версию
description: Как перейти с Kubernetes 1.36 на 1.37 — порядок, пакеты, kubeadm upgrade и откат.
---

В [предыдущей главе](/operations/upgrade/) описано patch-обновление: `1.36.5 → 1.36.6`. Здесь — другой случай: переход `1.36 → 1.37`. Меняются не только патчи, но и минорная версия kubelet, kubeadm, API и etcd, поэтому это отдельная и более рискованная работа.

:::note[В этой главе]
**Нужно знать:** patch-обновление Kubernetes и роль Cilium в кластере.
**Узнаете:** чем минорное обновление отличается от patch, почему нельзя перескочить версию, как менять пакеты и в каком порядке обновлять ноды.
**Важно:** официально поддерживается переход только на **одну** минорную версию вперёд. `1.35 → 1.37` напрямую не выполняется.
:::

## Сначала проверьте, есть ли цель

Пакеты Kubernetes в проекте берутся из репозитория РЕД ОС и имеют имя с минорной версией: `kubernetes1.36`, `kubernetes1.37`. Поэтому первый вопрос — существует ли нужный набор пакетов:

```bash
dnf list available 'kubernetes1.37*'
dnf list available 'cri-tools1.37'
```

Если список пуст, переходить некуда: репозиторий ещё не содержит нужный минор. Не смешивайте пакеты разных минорных версий и не подключайте сторонние репозитории Kubernetes «на время» — проект рассчитан на пакеты РЕД ОС.

Полезно сразу посмотреть, что именно тянет метапакет:

```bash
dnf repoquery --requires kubernetes1.37
```

Пример вывода (сокращён):

```text
kubernetes1.37-master = 1.37.1-1
kubernetes1.37-node = 1.37.1-1
```

Именно поэтому в `ansible/group_vars/all.yml` две переменные: `k8s_minor_version` (для имён пакетов) и `k8s_version` (для `kubeadm`).

## Что нужно проверить до начала

### Совместимость Cilium

Cilium поддерживает не любую версию Kubernetes, и матрица у каждой ветки своя: [1.20](https://docs.cilium.io/en/v1.20/network/kubernetes/compatibility/) протестирована с 1.33–1.36, [1.21](https://docs.cilium.io/en/v1.21/network/kubernetes/compatibility/) — с 1.34–1.37. Значит, на 1.36 годится текущая 1.20, а для 1.37 нужна 1.21, которая с 1.36 тоже работает. Поэтому в этом переходе Cilium обновляют **первым**, до Kubernetes, пока кластер ещё на 1.36. Пошаговый план, pre-flight и обновление CRD — в главе [«Обновление Cilium, kube-vip, Envoy Gateway и NFS CSI»](/operations/upgrade-addons/).

### Удалённые API и поля

Прочитайте release notes Kubernetes 1.37. Ищите:

- удалённые версии API (`v1beta1` и подобные) — их используют ваши манифесты и CRD;
- изменения в kubelet и в конфигурации kubeadm;
- изменения Admission-плагинов и политик.

Быстрая проверка используемых API на стенде:

```bash
kubectl api-resources --verbs=list --namespaced -o name | head
kubectl get --raw /metrics | grep apiserver_requested_deprecated_apis
```

Второй запрос показывает, обращался ли кто-то к устаревшим API. Если метрика не пуста — сначала исправьте манифесты, потом обновляйтесь.

### cgroup v2

С Kubernetes 1.37 kubelet по умолчанию отказывается запускаться на cgroup v1 (`FailCgroupV1: true`). РЕД ОС 8 основана на RHEL 8, где по умолчанию используется cgroup v1, — проверьте каждую ноду:

```bash
stat -fc %T /sys/fs/cgroup
```

`cgroup2fs` — всё в порядке. `tmpfs` — нода на cgroup v1: сначала переведите её на cgroup v2 (параметр ядра `systemd.unified_cgroup_hierarchy=1`), убедитесь, что текущий kubelet работает, и только потом обновляйтесь.

### Резервные копии

- snapshot etcd (команда — в главе про patch-обновление);
- резервные копии данных приложений;
- копия `ansible/group_vars/all.yml` и inventory;
- окно обслуживания: обновление нескольких нод занимает часы, а не минуты.

## Почему нельзя просто запустить playbook

Роль `kubeadm` ставит пакеты на **все** ноды сразу. Если поменять версию в `group_vars/all.yml` и запустить `ansible-playbook site.yml`, пакеты обновятся на всех машинах одновременно — это нарушает главное правило: одна нода за раз, control-plane последовательно.

Поэтому порядок такой: переменные в репозитории меняем **заранее** (чтобы код отражал цель), а пакеты и `kubeadm upgrade` выполняем вручную по нодам. Роли дополнений (`--tags cilium`, `--tags gateway`, `--tags nfs-csi`) запускать можно — они работают с API, а не с пакетами нод.

:::caution[Частая ошибка]
`ansible-playbook site.yml --tags bootstrap` после смены `k8s_minor_version` обновит kubelet и kubeadm на всех нодах сразу и может оставить кластер в смешанном состоянии. Для минорного обновления используйте `bootstrap` только по одной ноде (`--limit`) или не используйте вовсе.
:::

## Шаг 0. Подготовьте репозиторий

В `ansible/group_vars/all.yml`:

```yaml
k8s_minor_version: "1.37"
k8s_version: "1.37.1"
```

Точный патч берите из `dnf list available 'kubernetes1.37*'`, а не из интернета.

Запомните: с этого момента IaC описывает **целевое** состояние, а кластер ещё на 1.36. Это нормально на время окна обслуживания, но не должно длиться неделями.

## Шаг 1. Первая control-plane

### Обновите пакеты

```bash
sudo dnf install --allowerasing 'kubernetes1.37' 'kubernetes1.37-kubeadm' 'cri-tools1.37'
```

Прочитайте транзакцию перед подтверждением: dnf покажет, что будет установлено, заменено или удалено. `--allowerasing` нужен, потому что пакеты нового минора заменяют пакеты старого, — так же делает [официальная инструкция РЕД ОС по обновлению](https://redos.red-soft.ru/base/redos-8_0/8_0-administation/8_0-containers/8_0-kubernetes/8_0-update-kubernetes/8_0-update-kubernetes-with-containerd/8_0-update-kubernetes-with-containerd-minore-version/). Если dnf предлагает удалить пакеты 1.36 — это ожидаемо, оба набора предоставляют одни и те же бинарники, но убедитесь, что удаляются именно они, а не containerd.

Проверьте, что новый `kubeadm` действительно используется:

```bash
kubeadm version -o short
```

```text
v1.37.1
```

### Посмотрите план

```bash
sudo kubeadm upgrade plan v1.37.1
```

Пример вывода (сокращён):

```text
[upgrade/config] Making sure the configuration is correct:
[upgrade/version] You have chosen to change the cluster version to "v1.37.1"
COMPONENT                 CURRENT   TARGET
kube-apiserver            v1.36.5   v1.37.1
kube-controller-manager   v1.36.5   v1.37.1
kube-scheduler            v1.36.5   v1.37.1
kube-proxy                v1.36.5   v1.37.1
CoreDNS                   v1.12.1   v1.12.1
etcd                      3.6.1     3.6.5
```

Сверьте `TARGET`. Если kubeadm предлагает не ту версию — остановитесь и разберитесь, откуда она взялась.

Может появиться предупреждение о устаревших полях в ConfigMap `kubeadm-config` — прочитайте его и исправьте до `apply`.

### Snapshot etcd

Перед первым `apply`:

```bash
sudo etcdctl snapshot save /root/etcd-pre-1.37.db \
  --endpoints=https://127.0.0.1:2379 \
  --cacert=/etc/kubernetes/pki/etcd/ca.crt \
  --cert=/etc/kubernetes/pki/etcd/server.crt \
  --key=/etc/kubernetes/pki/etcd/server.key
```

Скопируйте файл вне узла. Для минорного обновления это не формальность: откат возможен практически только через восстановление.

### Примените обновление

```bash
sudo kubeadm upgrade apply v1.37.1 --yes \
  --skip-phases=addon/kube-proxy
```

`--skip-phases=addon/kube-proxy` по-прежнему обязателен: kube-proxy в кластере нет, его роль выполняет Cilium.

### Выведите ноду из работы

При минорном обновлении kubelet ноду обязательно дренируют — включая control-plane: там работают CoreDNS и другие поды:

```bash
kubectl drain <НОДА> --ignore-daemonsets --delete-emptydir-data
```

### Перезапустите kubelet

Пакеты обновились, но работающий kubelet продолжает использовать старый бинарник:

```bash
sudo systemctl daemon-reload
sudo systemctl restart kubelet
```

### Верните ноду и проверьте

```bash
kubectl uncordon <НОДА>
kubectl get nodes
kubectl -n kube-system get pods
kubectl -n kube-system get ds
```

Нода должна быть `Ready`, control-plane Pod'ы — `Running`. Только после этого переходите к следующей машине.

## Шаг 2. Остальные control-plane

По одной ноде, каждый раз с проверкой кластера между шагами:

```bash
# на ноде:
sudo dnf install --allowerasing 'kubernetes1.37' 'kubernetes1.37-kubeadm' 'cri-tools1.37'
sudo kubeadm upgrade node --skip-phases=addon/kube-proxy

# с машины с kubectl — drain обязателен и для control-plane:
kubectl drain <НОДА> --ignore-daemonsets --delete-emptydir-data

# снова на ноде:
sudo systemctl daemon-reload
sudo systemctl restart kubelet

# с машины с kubectl:
kubectl uncordon <НОДА>
```

`--skip-phases=addon/kube-proxy` обязателен и здесь: обновление аддонов kubeadm откладывает до конца обновления control-plane, поэтому на последней из них `kubeadm upgrade node` попытается установить и kube-proxy. На worker'ах флаг не нужен — аддоны обновляются только на control-plane.

На остальных control-plane не выполняют `kubeadm upgrade apply`: эта команда относится к обновлению кластера целиком и запускается один раз.

Не обновляйте две control-plane параллельно: каждая временно выходит из кворума etcd.

## Шаг 3. Workers

Для каждого worker'а — сначала вывести из работы, потом обновлять:

```bash
kubectl drain <NODE> --ignore-daemonsets --delete-emptydir-data
```

На самой ноде:

```bash
sudo dnf install --allowerasing 'kubernetes1.37' 'kubernetes1.37-kubeadm' 'cri-tools1.37'
sudo kubeadm upgrade node
sudo systemctl daemon-reload
sudo systemctl restart kubelet
```

Верните ноду в работу:

```bash
kubectl uncordon <NODE>
```

`drain` не гарантирует отсутствие простоя: Pod'ы без реплик и без PodDisruptionBudget будут недоступны, пока переезжают. Для приложений с несколькими репликами проверьте, что они действительно распределены по нодам.

## Шаг 4. Приведите dnf в порядок

После обновления ноды строка исключения в `/etc/dnf/dnf.conf` всё ещё указывает на старый минор:

```ini
exclude=kubernetes1.36*
```

Она больше не защищает новые пакеты. Замените её на актуальную:

```ini
exclude=kubernetes1.37*
```

Это делает роль `kubeadm` при следующем запуске, но запускать её на весь стенд имеет смысл только после того, как **все** ноды обновлены. Пока обновление идёт, правьте файл вручную на каждой ноде после её обновления.

## Финальные проверки

```bash
kubectl get nodes -o wide
kubectl -n kube-system get pods
kubectl -n kube-system get ds
kubectl get gatewayclass
kubectl -n gateway get gateway main
kubectl get ciliumloadbalancerippool
```

Пример `kubectl get nodes -o wide` после обновления:

```text
NAME          STATUS   ROLES           AGE   VERSION
k8s-cp-1      Ready    control-plane   30d   v1.37.1
k8s-cp-2      Ready    control-plane   30d   v1.37.1
k8s-cp-3      Ready    control-plane   30d   v1.37.1
k8s-worker-1  Ready    <none>          30d   v1.37.1
```

Проверьте:

- все ноды показывают целевую версию;
- нет `CrashLoopBackOff` и лишних рестартов;
- kube-proxy не появился;
- Cilium агенты `Running`, узлы `Ready`;
- Gateway `PROGRAMMED=True`, приложения отвечают;
- новые Pod'ы создаются и получают адреса.

Полезно прогнать и штатные проверки из главы [«Проверка после установки»](/deployment/verify/).

## Откат

Обратного `kubeadm downgrade` не существует. План отката — это план восстановления:

1. Остановить обновление остальных нод.
2. Собрать состояние: `kubectl get nodes`, `describe`, журналы kubelet, `kubectl -n kube-system logs`.
3. Восстановить etcd из snapshot на первой control-plane (порядок восстановления etcd — в документации kubeadm и etcd, и его нужно отработать заранее на копии стенда).
4. При необходимости переустановить пакеты старого минора и пересоздать ноды.

Поэтому минорное обновление сначала проходят на тестовом стенде, а не на единственном кластере.

## После успеха

Обновите в репозитории:

```yaml
k8s_minor_version: "1.37"
k8s_version: "1.37.1"
```

и проверьте, что `cilium_version`, `envoy_gateway_version`, `nfs_csi_chart_version` соответствуют прочитанным release notes. Затем можно запускать `ansible-playbook site.yml` — он должен быть идемпотентным и ничего не менять.

## Проверьте себя

- Почему `1.35 → 1.37` напрямую не выполняется?
- Чем `k8s_minor_version` отличается от `k8s_version`?
- Почему пакеты нельзя обновить через `ansible-playbook site.yml --tags bootstrap`?
- Зачем после `kubeadm upgrade node` перезапускают kubelet?
- Почему при минорном обновлении drain обязателен и для control-plane?
- Что делать, если в репозитории нет пакетов нужного минора?
- Почему откат минорного обновления — это восстановление, а не downgrade?

<details>
<summary>Показать ответы</summary>

- **Один шаг.** kubeadm официально поддерживает переход только на следующую минорную версию; переходы через одну не тестируются.
- **Две переменные.** `k8s_minor_version` задаёт имена пакетов (`kubernetes1.37`), `k8s_version` — полную версию для `kubeadm` и `kubelet`.
- **Bootstrap.** Роль ставит пакеты на все ноды сразу, а минорное обновление требует по одной ноде и последовательного обновления control-plane.
- **Kubelet.** Пакет заменяет бинарник, но работающий процесс продолжает использовать старую версию до перезапуска.
- **Drain.** Это требование официальной процедуры для минорного обновления kubelet: на control-plane работают CoreDNS и другие поды, и их переносят штатно, до перезапуска.
- **Нет пакетов.** Обновление не начинают: переходят позже, когда набор появится в репозитории, либо меняют план, а не источник пакетов.
- **Откат.** Формат данных etcd и API меняются; вернуть старые пакеты недостаточно, поэтому заранее готовят snapshot и проверенный план восстановления.
</details>
