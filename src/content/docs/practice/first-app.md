---
title: Первое приложение через Gateway
description: Полный пример Namespace, Deployment, Service и HTTPRoute с проверкой внешнего доступа и масштабированием.
---

В этой главе вы публикуете простое приложение через уже установленный `Gateway/main`. Цель — проверить всю цепочку, а не изучить nginx.

:::note[В этой главе]
**Нужно знать:** Pod, Deployment, Service и HTTPRoute ([манифесты](/basics/manifests/), [Gateway API](/technologies/gateway/)).
**Узнаете:** как собрать полный манифест приложения, найти внешний адрес, проверить запрос без DNS и масштабировать приложение.
**Понадобится:** работающий кластер и настроенный `kubectl` (см. [проверку кластера](/deployment/verify/)).
:::

## Перед началом

На контроллере из `ansible`:

```bash
export KUBECONFIG="$PWD/inventory/.join/admin.conf"
kubectl get nodes
kubectl get gatewayclass envoy-gateway
kubectl -n gateway get gateway main
```

Узлы должны быть Ready, GatewayClass — Accepted, у Gateway — listener `http`.

Выберите DNS-имя, например `demo.apps.example.com`. Если DNS ещё не настроен, позже проверим запрос через заголовок Host или `curl --resolve`.

## 1. Создайте манифест

Сохраните на контроллере как `web-demo.yaml`:

```yaml title="web-demo.yaml"
apiVersion: v1
kind: Namespace
metadata:
  name: demo
---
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
---
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: web
  namespace: demo
spec:
  parentRefs:
    - name: main
      namespace: gateway
      sectionName: http
  hostnames:
    - demo.apps.example.com
  rules:
    - backendRefs:
        - name: web
          port: 80
```

Замените hostname на своё имя. Тег образа зафиксирован для воспроизводимости примера; перед применением убедитесь, что он доступен вашим узлам.

### Что означает каждое поле

Манифест большой, но состоит из четырёх знакомых объектов. Разберём только то, что важно для этой главы.

| Блок | Смысл | Частая ошибка |
|---|---|---|
| `Namespace demo` | логическая папка для объектов главы | объекты попадут в `default` и смешаются с другими |
| `replicas: 2` | Kubernetes поддерживает две копии Pod'а | думать, что это два контейнера в одном Pod'е |
| `selector.matchLabels` и `labels` | связка «Deployment → его Pod'ы» | метки не совпали — Deployment показывает 0 готовых Pod'ов |
| `requests` | ресурсы, зарезервированные под Pod | указать больше свободного на узлах — Pod останется `Pending` |
| `cpu: 50m` | 50 тысячных ядра, то есть 5% одного CPU | читать как «50 мегагерц» или «50 ядер» |
| `memory: 64Mi` / `128Mi` | 64 и 128 мебибайт (не мегабайт) | путать `Mi` и `M` |
| `readinessProbe` | пока проверка `/` не прошла, Pod не получает трафик | ждать ответа от Pod'а, который ещё не Ready |
| `Service` | постоянное имя и порт для набора Pod'ов | указать `port` вместо `targetPort` или наоборот |
| `HTTPRoute.parentRefs` | ссылка на Gateway `main` в namespace `gateway` | указать имя приложения вместо имени Gateway |
| `sectionName: http` | выбрать listener Gateway по имени | listener с таким именем отключён или переименован |
| `hostnames` | по какому имени срабатывает маршрут | запрос без нужного `Host` не попадёт в маршрут |
| `backendRefs` | куда отправить запрос | имя или порт не совпадают с Service |

:::caution[Самая частая ошибка новичка]
`parentRefs.name` — это имя **Gateway** (`main` в namespace `gateway`), а не имя вашего приложения. Если написать там `web`, маршрут не подключится ни к какому Gateway, и снаружи вы получите 404, хотя Pod'ы будут работать.
:::

## 2. Примените ресурсы

```bash
kubectl apply -f web-demo.yaml
```

Что произойдёт:

1. Создастся namespace `demo`.
2. Deployment создаст ReplicaSet и два Pod'а.
3. Service свяжет Pod'ы по метке `app: web`.
4. HTTPRoute свяжет hostname с Service через Gateway.

Проверка:

```bash
kubectl -n demo get pods -o wide
kubectl -n demo get deployment,service
kubectl -n demo get httproute web
kubectl -n demo describe httproute web
```

Ожидается два готовых Pod'а и принятый маршрут. Если условие `Accepted` или `ResolvedRefs` имеет `False`, читайте причину в status.

Флаги в этих командах означают:

- `-n demo` — работать в namespace `demo`, а не в текущем;
- `-o wide` — добавить в таблицу IP и узел;
- `-o yaml` — показать объект целиком, включая `status`.

Пример вывода `kubectl -n demo get pods -o wide`:

```text
NAME                   READY   STATUS    RESTARTS   AGE   IP            NODE
web-6b7c9d4f5b-2xk9p   1/1     Running   0          40s   10.244.1.15   k8s-w-1
web-6b7c9d4f5b-q8m2v   1/1     Running   0          40s   10.244.2.21   k8s-w-2
```

`READY 1/1` означает, что контейнер запущен и readinessProbe прошла. `Running` без `1/1` — контейнер работает, но трафик ещё не получает.

## 3. Найдите внешний адрес

```bash
kubectl -n envoy-gateway-system get svc -o wide
```

Найдите Service с `TYPE=LoadBalancer` и запишите его `EXTERNAL-IP`. Не выбирайте ClusterIP: он доступен только внутри кластера.

Проверьте также, что адрес входит в ваш `cilium_lb_ip_pool`:

```bash
kubectl get ciliumloadbalancerippool default -o yaml
```

## 4. Проверьте без DNS

Подставьте IP и hostname:

```bash
curl -v \
  -H 'Host: demo.apps.example.com' \
  http://<EXTERNAL-IP>/
```

Ожидается HTTP-ответ nginx, обычно страница приветствия.

Заголовок `Host` важен: HTTPRoute выбирает маршрут по имени. Запрос без нужного Host может не попасть в ваш маршрут.

Если DNS уже указывает на внешний IP:

```bash
curl -v http://demo.apps.example.com/
```

Для точечной проверки DNS без изменения системного resolver:

```bash
curl -v \
  --resolve demo.apps.example.com:80:<EXTERNAL-IP> \
  http://demo.apps.example.com/
```

## 5. Проследите весь путь

```text
curl с Host demo.apps.example.com
  → LoadBalancer IP Envoy
  → listener http Gateway/main
  → HTTPRoute/web по hostname
  → Service/web:80
  → один из готовых Pod'ов web
```

Проверьте endpoints Service:

```bash
kubectl -n demo get endpoints web -o yaml
kubectl -n demo get pods --show-labels
```

Если Service существует, но endpoints пуст, обычно не совпали labels или readinessProbe ещё не прошла.

## 6. Масштабируйте

```bash
kubectl -n demo scale deployment/web --replicas=3
kubectl -n demo rollout status deployment/web
kubectl -n demo get pods -o wide
```

Service автоматически начнёт направлять запросы на три готовых Pod'а. HTTPRoute менять не нужно: он ссылается на стабильный Service, а не на конкретный Pod.

Повторите curl несколько раз. Вы можете не увидеть разные имена Pod'ов, потому что стандартная страница nginx их не показывает; для проверки распределения используйте логи или отдельное тестовое приложение.

## 7. Посмотрите журналы и историю

```bash
kubectl -n demo logs deployment/web --tail=50
kubectl -n demo rollout history deployment/web
```

При нескольких контейнерах или подах уточняйте имя Pod'а. Журналы помогают убедиться, что запросы доходят до приложения.

## 8. Проверьте самовосстановление

Выберите один учебный Pod и удалите его:

```bash
kubectl -n demo delete pod <ИМЯ-POD>
kubectl -n demo get pods -w
```

Deployment заметит недостающую реплику и создаст новый Pod. Не делайте это с системными компонентами без понимания последствий.

Остановить наблюдение — Ctrl+C.

## 9. Добавьте HTTPS позже

Сначала добейтесь HTTP. Затем:

1. Убедитесь, что `gateway_https_enabled: true` и Secret в namespace `gateway` существуют.
2. Проверьте listener 443 у `Gateway/main`.
3. Добавьте HTTPS-секцию в HTTPRoute, если она требуется вашей схемой.
4. Проверьте TLS отдельно от HTTP.

Для самоподписанного сертификата:

```bash
curl -vk \
  --resolve demo.apps.example.com:443:<EXTERNAL-IP> \
  https://demo.apps.example.com/
```

`-k` отключает проверку доверия и допустим только для этой лабораторной проверки.

## 10. Уберите учебные ресурсы

Если namespace `demo` использовался только для этой главы:

```bash
kubectl delete namespace demo
```

:::caution[Удаление namespace удаляет всё внутри]
Не применяйте команду, если в `demo` появились другие приложения, Secrets или PVC. В этой главе постоянного хранилища не создаётся.
:::

## Проверьте себя

- Почему Pod может быть `Running`, но не получать трафик?
- Чем `port` Service отличается от `targetPort`?
- Почему HTTPRoute ссылается на Service, а не на конкретный Pod?
- Что проверять при 503 и чем это отличается от 404?
- Почему `curl -k` допустим только в лаборатории?

<details>
<summary>Показать ответы</summary>

- **Running без трафика.** Не прошла readinessProbe, поэтому Pod не попал в endpoints Service.
- **`port` и `targetPort`.** `port` слушает сам Service, `targetPort` — порт внутри контейнера, куда Service пересылает запрос.
- **Service вместо Pod.** Pod'ы пересоздаются и меняют IP, а Service остаётся стабильной точкой; HTTPRoute ссылается на него.
- **503 и 404.** 503 обычно означает пустые endpoints или неготовые Pod'ы за Service, 404 — что запрос дошёл до Envoy, но не совпал с hostname, путём или маршрутом.
- **`curl -k`.** Он отключает проверку сертификата, поэтому подходит только для самоподписанного учебного стенда.
</details>

## Если что-то не работает

| Симптом | Что проверить |
|---|---|
| Pod `Pending` | `describe pod`, ресурсы узлов, taints, события scheduler |
| `ImagePullBackOff` | имя/тег образа, registry, DNS и сеть узла |
| Pod не Ready | readinessProbe, логи приложения |
| HTTPRoute не Accepted | Gateway name/namespace, sectionName, status conditions |
| EXTERNAL-IP pending | LB pool, Service, Cilium |
| 404 | hostname, HTTPRoute, путь, принят ли маршрут |
| 503 | endpoints Service, готовность Pod'ов |
| Таймаут снаружи | маршрутизация к LB IP, L2-сеть, firewall |

Дальше — [проверка постоянного хранилища](/practice/storage-lab/).
