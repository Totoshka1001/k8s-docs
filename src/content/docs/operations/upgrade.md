---
title: Обновление Kubernetes
description: Patch-обновление по одной ноде, snapshot etcd, kubeadm upgrade и защита от возврата kube-proxy.
---

Обновление Kubernetes — рискованная операция, особенно на control-plane. Проект защищает пакеты от случайного `dnf update`, поэтому обновление всегда выполняется осознанно.

Эта глава описывает **patch-обновление внутри минорной версии**, например `1.36.5 → 1.36.6`. Она не выполняется автоматически при чтении сайта.

Смежные главы:

- [Переход на следующую минорную версию](/operations/upgrade-minor/) — `1.36 → 1.37`;
- [Обновление Cilium, kube-vip, Envoy Gateway и NFS CSI](/operations/upgrade-addons/) — дополнения кластера.

:::note[В этой главе]
**Нужно знать:** что такое control-plane, etcd и kubelet.
**Узнаете:** почему пакеты защищены от `dnf update`, зачем snapshot etcd и в каком порядке обновлять ноды.
**Важно:** без здорового кластера и резервных копий обновление не начинают.
:::

## Перед обновлением

- Прочитайте changelog нужной версии.
- Проверьте доступность пакетов в репозитории РЕД ОС.
- Убедитесь, что кластер здоров: все узлы Ready, нет непонятных CrashLoop.
- Убедитесь, что есть резервные копии данных приложений.
- Спланируйте окно обслуживания.
- Обновляйте **только одну ноду за раз**.
- Никогда не обновляйте несколько etcd-узлов параллельно.

Проверка:

```bash
kubectl get nodes -o wide
kubectl -n kube-system get pods
dnf list available 'kubernetes1.36*'
```

## Почему dnf требует специального флага

Роль `kubeadm` добавляет:

```ini
exclude=kubernetes1.36*
```

в `/etc/dnf/dnf.conf`. Поэтому обычный `dnf update` не меняет Kubernetes.

Для осознанного обновления используют:

```bash
sudo dnf --disableexcludes=main update 'kubernetes1.36*'
```

`--disableexcludes=main` временно отключает исключения из `[main]`. Не удаляйте защиту из файла без необходимости.

## Шаг 1. Первая control-plane

Пример ниже использует `1.36.6` как цель. Замените её на фактическую выбранную версию.

### Обновите пакеты

```bash
sudo dnf --disableexcludes=main update 'kubernetes1.36*'
```

:::note[Порядок пакетов]
Официальная процедура kubeadm на первой ноде обновляет сначала только kubeadm, а kubelet и kubectl — после `kubeadm upgrade apply`. Одна транзакция здесь допустима: работающий kubelet использует старый бинарник до перезапуска. Главное — не перезапускайте kubelet, пока не завершится `kubeadm upgrade apply`.
:::

### Посмотрите план

```bash
sudo kubeadm upgrade plan v1.36.6
```

План показывает компоненты и действия. Не продолжайте при неожиданной целевой версии или ошибках.

Упрощённый пример вывода:

```text
COMPONENT                 CURRENT   TARGET
kube-apiserver            v1.36.5   v1.36.6
kube-controller-manager   v1.36.5   v1.36.6
kube-scheduler            v1.36.5   v1.36.6
kube-proxy                v1.36.5   v1.36.6
CoreDNS                   v1.12.1   v1.12.1
etcd                      3.6.1     3.6.1
```

Сверьте `TARGET` со своей целью. `kube-proxy` в списке может присутствовать как компонент kubeadm, но устанавливать его не нужно — его роль выполняет Cilium.

### Сохраните etcd snapshot

Перед первым обновлением control-plane:

```bash
sudo etcdctl snapshot save /root/etcd-pre-upgrade.db \
  --endpoints=https://127.0.0.1:2379 \
  --cacert=/etc/kubernetes/pki/etcd/ca.crt \
  --cert=/etc/kubernetes/pki/etcd/server.crt \
  --key=/etc/kubernetes/pki/etcd/server.key
```

Проверьте файл и сохраните его вне узла в защищённое место. Snapshot etcd содержит состояние кластера и должен защищаться как секрет.

### Примените upgrade

```bash
sudo kubeadm upgrade apply v1.36.6 --yes \
  --skip-phases=addon/kube-proxy
```

Флаг `--skip-phases=addon/kube-proxy` критичен: без него kubeadm может вернуть kube-proxy, хотя его функцию выполняет Cilium.

`--yes` подтверждает действие без интерактивного вопроса. Используйте его только после чтения plan.

### Перезапустите kubelet

Пакеты обновились, но работающий kubelet продолжает использовать старый бинарник:

```bash
sudo systemctl daemon-reload
sudo systemctl restart kubelet
```

Именно версия kubelet отображается в `kubectl get nodes`: без перезапуска нода будет показывать старую версию, хотя control-plane уже обновлён.

### Проверьте

```bash
kubectl get nodes
kubectl -n kube-system get pods
kubectl -n kube-system get ds
```

Дождитесь Ready и работоспособности control-plane, прежде чем переходить к следующей ноде.

## Шаг 2. Остальные control-plane

По одной ноде:

```bash
sudo dnf --disableexcludes=main update 'kubernetes1.36*'
sudo kubeadm upgrade node --skip-phases=addon/kube-proxy
sudo systemctl daemon-reload
sudo systemctl restart kubelet
```

Флаг `--skip-phases=addon/kube-proxy` нужен и здесь: при `kubeadm upgrade apply` на первой ноде обновление аддонов откладывается, пока остальные control-plane не обновлены (в выводе это строка `Skipping upgrade of addons...`). Поэтому на последней control-plane `kubeadm upgrade node` обновит и CoreDNS, и kube-proxy. CoreDNS нужен, kube-proxy — нет.

После каждой ноды повторяйте проверку здоровья кластера. Не начинайте следующую, пока текущая не восстановилась.

На дополнительных control-plane не выполняйте `kubeadm upgrade apply`: эта команда относится к первому этапу обновления кластера.

## Шаг 3. Workers

Также по одной ноде:

```bash
sudo dnf --disableexcludes=main update 'kubernetes1.36*'
sudo kubeadm upgrade node
sudo systemctl daemon-reload
sudo systemctl restart kubelet
```

На worker'ах флаг `--skip-phases` не нужен: аддоны обновляются только на control-plane.

### Нужен ли drain

Перезапуск kubelet сам по себе поды не убивает: контейнеры продолжают работать. Drain нужен на случай, если нода не поднимется после обновления или потребует перезагрузки, — тогда поды на ней остановятся жёстко, без SIGTERM. Посмотрите, что живёт на ноде:

```bash
kubectl get pods -A -o wide --field-selector spec.nodeName=<НОДА>
kubectl get deploy,statefulset -A
kubectl get pdb -A
```

- **Несколько реплик, распределённых по разным нодам** (проверьте колонку NODE) — drain можно пропустить: оставшиеся реплики продолжают отвечать.
- **Одна реплика** — простой будет в любом случае; drain делает его коротким и контролируемым: под штатно переедет на другую ноду до обновления.
- **Базы данных и другие StatefulSet** — drain обязателен: жёсткая остановка грозит незакрытыми транзакциями и долгим восстановлением.
- **emptyDir и hostPath** — при drain под потеряет локальные данные; убедитесь, что они не нужны.
- **PodDisruptionBudget** — drain его уважает и может ждать: это признак, что приложение чувствительно к простоям.

Порядок с drain:

```bash
kubectl drain <НОДА> --ignore-daemonsets --delete-emptydir-data
# обновите ноду командами выше
kubectl uncordon <НОДА>
```

Для однорепличных приложений простой при drain неизбежен, поэтому обновление таких нод выполняют в окно обслуживания. Процедура пакетного обновления сама по себе не гарантирует отсутствие простоя приложения.

## Финальные проверки

```bash
kubectl get nodes -o wide
kubectl -n kube-system get pods
kubectl -n kube-system get ds
```

Проверьте:

- версия всех узлов соответствует целевой;
- нет неожиданных рестартов;
- kube-proxy не вернулся;
- приложения и Gateway работают;
- Cilium остаётся совместимым и Ready.

## Обновите IaC после факта

Если фактический patch изменился, обновите:

```yaml
k8s_version: "1.36.6"
```

в `ansible/group_vars/all.yml`.

Роль пакетов не должна использоваться для неожиданного downgrade. Значение нужно, чтобы код отражал реальность кластера и корректно инициализировал новые стенды.

## Обновление минорной версии

Переход `1.36 → 1.37` — отдельная работа, а не продолжение этой главы:

1. Проверить матрицу совместимости Cilium.
2. При необходимости сначала обновить Cilium поддерживаемым способом.
3. Проверить Gateway API, Envoy Gateway, NFS CSI и их CRD.
4. Выполнить kubeadm upgrade по поддерживаемой последовательности.
5. Проверить приложения и резервные копии.

Порядок действий, пакеты и откат разобраны в главе [«Переход на следующую минорную версию»](/operations/upgrade-minor/), работа с дополнениями — в главе [«Обновление Cilium, kube-vip, Envoy Gateway и NFS CSI»](/operations/upgrade-addons/). Не начинайте минорное обновление только потому, что репозиторий показывает новую версию.

## Восстановление

Если обновление пошло не так:

- не продолжайте остальные ноды;
- соберите `kubectl get`, `describe`, logs и journal kubelet;
- проверьте etcd и API;
- используйте заранее проверенный план восстановления из snapshot/резервных копий.

Само наличие snapshot не означает, что восстановление будет простым. Для production отработайте restore на копии стенда заранее.

## Проверьте себя

- Почему обычный `dnf update` не обновляет Kubernetes?
- Зачем нужен `--skip-phases=addon/kube-proxy`?
- Почему сразу после `kubeadm upgrade apply` нода в `kubectl get nodes` показывает старую версию?
- Почему нельзя обновлять несколько control-plane одновременно?
- Чем `kubeadm upgrade apply` отличается от `kubeadm upgrade node`?
- Когда перед обновлением worker'а нужен drain?
- Что обновить в репозитории после успешного обновления?

<details>
<summary>Показать ответы</summary>

- **`dnf update`.** В `/etc/dnf/dnf.conf` добавлен `exclude=kubernetes1.36*`, который блокирует случайное обновление.
- **`--skip-phases`.** Без него kubeadm вернёт kube-proxy, и его правила будут конфликтовать с Cilium. Флаг нужен и при `kubeadm upgrade node` на control-plane: обновление аддонов выполняется на последней из них.
- **Старая версия.** `kubectl get nodes` показывает версию kubelet, а работающий процесс использует старый бинарник до перезапуска службы.
- **Несколько control-plane.** Каждое обновление временно убирает узел из кворума etcd; параллельное обновление может его потерять.
- **`apply` и `node`.** `apply` обновляет кластер и выполняется на первой control-plane, `node` — на остальных нодах.
- **Drain.** Перезапуск kubelet поды не убивает; drain нужен, если на ноде есть однорепличные или stateful-приложения, а нода может не подняться после обновления.
- **В репозитории.** `k8s_version` в `ansible/group_vars/all.yml`, чтобы код отражал реальную версию кластера.
</details>
