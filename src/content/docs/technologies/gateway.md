---
title: Gateway API и Envoy Gateway
description: Как HTTP/HTTPS попадает в кластер и зачем нужны GatewayClass, Gateway, HTTPRoute и EnvoyProxy.
---

Service решает доступность набора Pod'ов, но для HTTP-приложений нужны имена хостов, маршруты и TLS. В проекте это делает связка Gateway API и Envoy Gateway.

:::note[В этой главе]
**Нужно знать:** что такое Service и HTTP.
**Узнаете:** зачем поверх Service нужен Gateway, чем GatewayClass, Gateway и HTTPRoute отличаются друг от друга и как устроен HTTPS-listener.
:::

## Почему не только Service

Service типа LoadBalancer предоставляет IP и передаёт трафик на порты. Он не описывает правила вроде:

- `demo.example.com` отправить в Service `demo`;
- `api.example.com/v1` отправить в другой Service;
- на порту 443 завершить TLS этим сертификатом.

Для таких правил нужен уровень маршрутизации приложений.

## Ingress и Gateway API

**Ingress** — старый стандартный ресурс Kubernetes для HTTP(S)-входа. **Gateway API** — более новая модель с разделением ролей и расширяемыми ресурсами.

Gateway API разделяет:

- инфраструктурный класс и реализацию;
- точку входа и listeners;
- маршруты приложений.

Проект выбирает Gateway API из-за более понятной модели и поддержки Envoy Gateway. Компромисс — дополнительные CRD и необходимость понимать несколько объектов вместо одного Ingress.

## Два компонента Envoy

**Envoy Gateway** — контроллер: читает ресурсы Gateway API и превращает их в конфигурацию.

**Envoy Proxy** — data plane: непосредственно принимает соединения и проксирует запросы.

```text
Gateway API resources
  → Envoy Gateway controller
    → конфигурация Envoy Proxy
      → запросы пользователей → backend Services → Pods
```

Chart устанавливается в `envoy-gateway-system` и сам добавляет необходимые CRD.

## GatewayClass

`GatewayClass` описывает, какой контроллер будет обслуживать Gateway:

```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: GatewayClass
metadata:
  name: envoy-gateway
spec:
  controllerName: gateway.envoyproxy.io/gatewayclass-controller
  parametersRef:
    group: gateway.envoyproxy.io
    kind: EnvoyProxy
    name: envoy-gateway
    namespace: envoy-gateway-system
```

`parametersRef` связывает класс с настройками инфраструктуры Envoy.

Проверка:

```bash
kubectl get gatewayclass envoy-gateway
```

В статусе должно быть условие `Accepted=True`. Само наличие имени в выводе без Accepted недостаточно.

Пример вывода:

```text
NAME            CONTROLLER                                      ACCEPTED   AGE
envoy-gateway   gateway.envoyproxy.io/gatewayclass-controller   True       10d
```

Столбец `ACCEPTED` — быстрый способ проверить, что контроллер вообще взял класс в работу.

## EnvoyProxy

Ресурс `EnvoyProxy` задаёт инфраструктуру прокси:

- `envoyDeployment.replicas: 2` — два экземпляра;
- `envoyService.externalTrafficPolicy: Cluster` — возможность отправить трафик на backend другого узла.

Выбран Deployment, а не DaemonSet: две реплики достаточны для стенда, нет необходимости запускать Envoy на каждом узле.

Для настоящей устойчивости нужно также проверить распределение реплик по узлам и ресурсы; число `2` само по себе не гарантирует размещение на разных машинах.

## Gateway

`Gateway` описывает точку входа и listeners:

```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata:
  name: main
  namespace: gateway
spec:
  gatewayClassName: envoy-gateway
  listeners:
    - name: http
      protocol: HTTP
      port: 80
      allowedRoutes:
        namespaces:
          from: All
```

Роль создаёт namespace `gateway` и всегда включает HTTP listener.

`allowedRoutes.from: All` разрешает маршрутам из других namespace ссылаться на этот Gateway. Это удобно для учебного `demo`, но ослабляет границы между командами. В многопользовательском кластере ограничивайте список или используйте `Same`.

## HTTPS listener

Если `gateway_https_enabled: true`, шаблон добавляет:

```yaml
- name: https
  protocol: HTTPS
  port: 443
  allowedRoutes:
    namespaces:
      from: All
  tls:
    mode: Terminate
    certificateRefs:
      - name: wildcard-tls
```

**TLS Terminate** означает, что Envoy расшифровывает TLS на входе. До backend Service трафик в этой конфигурации идёт уже по HTTP внутри кластера.

Secret должен находиться в namespace Gateway — здесь `gateway`.

При выключении флага server-side apply обновляет объект и убирает HTTPS listener. Не редактируйте шаблонный Gateway вручную: следующий запуск вернёт описанное состояние.

## TLS Secret

Переменные:

```yaml
gateway_tls_secret_name: "wildcard-tls"
gateway_tls_secret_cert: ""
gateway_tls_secret_key: ""
gateway_tls_selfsigned_common_name: "*.apps.example.com"
```

Если cert и key пустые **оба**, роль генерирует самоподписанный сертификат через OpenSSL на контроллере. Если вы задаёте собственный сертификат, заполняйте оба значения и защищайте закрытый ключ через подходящий секретный механизм.

Самоподписанный сертификат нужен только для проверки. Браузер не будет доверять ему без отдельной настройки доверия.

Wildcard `*.apps.example.com` покрывает `demo.apps.example.com`, но не `apps.example.com` и не `a.b.apps.example.com`.

Проект не включает автоматический выпуск Let's Encrypt и не настраивает DNS: это отдельные задачи.

## HTTPRoute

`HTTPRoute` связывает имя хоста и правила с backend Service:

```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: web
  namespace: demo
spec:
  parentRefs:
    - name: main
      namespace: gateway
  hostnames:
    - demo.apps.example.com
  rules:
    - backendRefs:
        - name: web
          port: 80
```

`parentRefs` ссылается на Gateway в другом namespace. Именно поэтому listener должен разрешать маршруты оттуда.

Полный пример будет в [практической главе](/practice/first-app/).

## Путь запроса

```text
DNS demo.apps.example.com → LoadBalancer IP
  → Cilium анонсирует адрес
  → Envoy Service
  → один из Envoy Proxy Pods
  → Gateway main / listener 80 или 443
  → HTTPRoute web
  → Service web:80
  → готовый Pod web:80
```

Если DNS указывает не туда, ещё не время смотреть логи приложения. Проверяйте цепочку слева направо.

Пример `kubectl -n gateway get gateway main`:

```text
NAME   CLASS           ADDRESS        PROGRAMMED   AGE
main   envoy-gateway   192.168.1.200  True         10d
```

`PROGRAMMED=True` означает, что Envoy получил конфигурацию этого Gateway. Если адрес пустой или `PROGRAMMED=False`, смотрите `describe gateway main` и Pod'ы в `envoy-gateway-system`.

## Проверка

```bash
kubectl get gatewayclass
kubectl -n gateway get gateway main
kubectl -n gateway get secret wildcard-tls
kubectl -n envoy-gateway-system get pods,svc
kubectl get httproute -A
```

Подробности:

```bash
kubectl -n gateway describe gateway main
kubectl -n demo describe httproute web
kubectl get svc -A
```

Найдите `EXTERNAL-IP` Envoy Service и проверьте Host-заголовок без изменения DNS:

```bash
curl -v \
  -H 'Host: demo.apps.example.com' \
  http://<EXTERNAL-IP>/
```

Для HTTPS самоподписанного стенда:

```bash
curl -vk \
  --resolve demo.apps.example.com:443:<EXTERNAL-IP> \
  https://demo.apps.example.com/
```

`--resolve` подставляет адрес только для этого запроса; `-k` лишь отключает проверку сертификата и не предназначен для production.

## Попробуйте сами

Выполните `kubectl -n gateway get gateway main -o yaml` и найдите в `status` условия `Accepted` и `Programmed`, а в `spec.listeners` — имена listener'ов. Сопоставьте имена с `sectionName` в HTTPRoute из практической главы. Только чтение.

## Проверьте себя

- Чем Envoy Gateway отличается от Envoy Proxy?
- Что делает GatewayClass, Gateway и HTTPRoute?
- Почему Service LoadBalancer недостаточно для Host-based routing?
- Что означает TLS Terminate?
- Зачем `allowedRoutes` учитывает namespace маршрута?
- Почему самоподписанный сертификат не решает доверие браузера?

<details>
<summary>Показать ответы</summary>

- **Controller и Proxy.** Envoy Gateway читает ресурсы Gateway API и настраивает конфигурацию, а Envoy Proxy принимает и проксирует трафик.
- **Три объекта.** GatewayClass — какая реализация обслуживает, Gateway — точка входа и listeners, HTTPRoute — правила по hostname и путям к Service.
- **Service.** Он не знает про имена хостов, пути и TLS-терминацию; это задачи уровня маршрутизации приложений.
- **TLS Terminate.** Envoy расшифровывает TLS на входе, а внутри кластера трафик идёт по HTTP.
- **`allowedRoutes`.** Маршрут живёт в своём namespace; Gateway разрешает или запрещает маршруты из других namespace.
- **Сертификат.** Браузер доверяет только сертификату, подписанному известным ему центром; самоподписанный требует ручного доверия.
</details>
