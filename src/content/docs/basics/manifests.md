---
title: Первый манифест и kubectl
description: YAML, Deployment, Service, labels, probes, resources и базовые команды kubectl.
---

Объекты Kubernetes обычно описывают в YAML-файлах — **манифестах**. Файл отправляют в API server, а кластер начинает приводить состояние к описанному.

:::note[В этой главе]
**Нужно знать:** что такое Pod и Deployment (глава [«Как устроен Kubernetes»](/basics/kubernetes/)).
**Узнаете:** как читать YAML-манифест, чем `spec` отличается от `status`, зачем нужны labels, probes и requests, и как безопасно смотреть объекты через `kubectl`.
:::

## Минимальный YAML

**YAML** — текстовый формат данных. Важны отступы пробелами; табуляция недопустима.

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
  namespace: demo
spec:
  replicas: 2
```

- `apiVersion` — версия API нужного типа;
- `kind` — тип объекта;
- `metadata` — имя, namespace, метки и другая идентификация;
- `spec` — желаемое состояние.

После применения Kubernetes добавляет служебные поля, включая `status`. **status — наблюдаемое состояние**, его не копируют в свои исходные манифесты.

## Полный пример приложения

```yaml title="web.yaml"
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
  namespace: demo
spec:
  replicas: 2
  selector:
    matchLabels:
      app: web
  template:
    metadata:
      labels:
        app: web
    spec:
      containers:
        - name: web
          image: nginx:1.29.3
          ports:
            - containerPort: 80
          resources:
            requests:
              cpu: 50m
              memory: 64Mi
            limits:
              memory: 128Mi
          readinessProbe:
            httpGet:
              path: /
              port: 80
```

Разберём ключевые поля.

### selector и labels

`matchLabels` говорит Deployment, какие Pod'ы относятся к нему. `template.metadata.labels` ставит эти метки создаваемым Pod'ам.

Метки в двух местах должны совпадать. Изменять selector существующего Deployment нельзя — это не обычная настройка, а неизменяемая часть объекта.

### replicas

`replicas: 2` означает две желаемые копии Pod'а, а не два контейнера внутри одного Pod'а.

### image

`image` указывает образ и версию. В примере версия зафиксирована тегом, а не `latest`.

Перед практическим применением проверьте, что указанная версия существует и доступна вашим узлам. Если используется собственный registry, замените адрес образа.

### containerPort

`containerPort: 80` документирует порт приложения и делает конфигурацию понятнее. Само это поле не публикует порт наружу. Для доступа нужен Service.

### requests и limits

**requests** — ожидаемый минимум ресурсов, который scheduler учитывает при выборе узла.

**limits** — ограничение потребления. `50m` означает 50 milliCPU, то есть 0,05 CPU. `64Mi` — 64 мебибайта памяти.

Если контейнер превысит memory limit, его могут завершить с OOMKilled. Слишком маленький limit не делает приложение эффективнее — он делает его нестабильным.

### readinessProbe

**readinessProbe** проверяет, готов ли Pod принимать трафик. Пока проверка не прошла, Pod не добавляют в backends Service.

Существует также **livenessProbe** для перезапуска зависшего контейнера. Неправильно настроенная livenessProbe способна вызвать бесконечные перезапуски, поэтому её добавляют после понимания поведения приложения.

## Добавляем Service

В тот же файл можно добавить второй документ через `---`:

```yaml title="web.yaml"
---
apiVersion: v1
kind: Service
metadata:
  name: web
  namespace: demo
spec:
  selector:
    app: web
  ports:
    - name: http
      port: 80
      targetPort: 80
```

- `selector` выбирает Pod'ы с меткой `app: web`;
- `port` — порт самого Service;
- `targetPort` — порт контейнера.

По умолчанию тип Service — `ClusterIP`: он доступен внутри кластера. Внешнюю публикацию через HTTPRoute разберём в [практике](/practice/first-app/).

## Создание Namespace

Объекты примера относятся к `demo`, и этот namespace должен существовать:

```bash
kubectl create namespace demo
kubectl apply -f web.yaml
```

Первая команда изменяет кластер. Повторный `create namespace` вернёт «AlreadyExists»; это не страшно. Декларативный вариант — описать Namespace манифестом и применять его вместе с остальными.

## kubeconfig

**kubeconfig** содержит адрес API, данные аутентификации и контексты. Проект забирает `admin.conf` с первой control-plane в `ansible/inventory/.join/admin.conf`.

На контроллере из каталога `ansible`:

```bash
export KUBECONFIG="$PWD/inventory/.join/admin.conf"
kubectl config current-context
kubectl get nodes
```

Переменная действует только в текущем shell. В новой сессии её нужно установить снова.

`admin.conf` даёт широкие права. Не публикуйте его и не используйте как обычный сертификат для каждого приложения.

## Основной цикл kubectl

### Посмотреть объекты

```bash
kubectl get nodes
kubectl get pods -n demo
kubectl get pods -A -o wide
kubectl get deployment,service -n demo
```

`-A` означает все namespace, `-o wide` добавляет, среди прочего, IP и узел.

Пример вывода `kubectl get nodes`:

```text
NAME       STATUS   ROLES           AGE   VERSION
k8s-cp-1   Ready    control-plane   12d   v1.36.5
k8s-cp-2   Ready    control-plane   12d   v1.36.5
k8s-w-1    Ready    <none>          12d   v1.36.5
```

`STATUS=Ready` — узел готов принимать Pod'ы. `ROLES=control-plane` отличает управляющий узел от worker'а. Если статус `NotReady`, сначала смотрят `kubectl describe node` и `systemctl status kubelet` на самом узле.

### Получить подробности

```bash
kubectl describe pod -n demo <ИМЯ-POD>
kubectl describe deployment -n demo web
kubectl get events -n demo --sort-by=.lastTimestamp
```

`describe` и события особенно полезны при Pending и ошибках скачивания образов.

### Посмотреть логи

```bash
kubectl logs -n demo <ИМЯ-POD>
kubectl logs -n demo <ИМЯ-POD> --previous
```

`--previous` показывает журнал предыдущего завершившегося контейнера, если он существует.

### Применить изменения

```bash
kubectl apply -f web.yaml
```

`apply` не означает «обновить весь кластер»: он создаёт или обновляет объекты из конкретного файла.

### Удалить объекты

```bash
kubectl delete -f web.yaml
```

Это удалит описанные Deployment и Service. Данные PVC и поведение связанных PV зависят от политики хранения; не удаляйте файлы с production-объектами без проверки.

## apply не заменяет Git

Kubernetes знает текущее состояние, но ваш репозиторий остаётся источником намерений. Не полагайтесь на ручной `kubectl edit`: следующий apply может перезаписать изменение, а другой инженер не узнает о нём.

Для учебной диагностики `edit` допустим, но устойчивые изменения записывайте в манифесты или Ansible-шаблоны.

## Попробуйте сами

Создайте в отдельном учебном namespace манифест с одним Deployment, примените его, затем измените `replicas` с 1 на 2 и снова выполните `apply`. Посмотрите `kubectl get pods -w`. Объясните, почему изменилось число Pod'ов, и удалите namespace. Не используйте namespace `default`.

## Проверьте себя

- Чем `spec` отличается от `status`?
- Зачем метки указаны и в selector, и в шаблоне Pod'а?
- Публикует ли `containerPort` приложение в интернет?
- Чем readinessProbe отличается от livenessProbe?
- Почему `requests` влияют на планирование?
- Что смотреть в первую очередь, если Pod не запускается?

<details>
<summary>Показать ответы</summary>

- **`spec` и `status`.** `spec` — что вы хотите получить, `status` — что кластер наблюдает фактически. `status` заполняет сам Kubernetes, в исходный манифест его не пишут.
- **Метки в двух местах.** `selector` говорит Deployment, какие Pod'ы его, а метки в шаблоне ставятся самим Pod'ам. Если они не совпадут, Deployment не увидит свои Pod'ы.
- **`containerPort`.** Нет, это документирующее поле. Доступ снаружи появляется только через Service и Gateway.
- **Probes.** readinessProbe решает, отправлять ли трафик, livenessProbe — перезапускать ли контейнер. Ошибка в liveness даёт бесконечные перезапуски.
- **`requests`.** По ним scheduler выбирает узел с достаточным запасом ресурсов.
- **Если Pod не запускается.** `kubectl describe pod` и `kubectl get events`: там видны причина Pending, ошибки образа и сообщения scheduler.
</details>
