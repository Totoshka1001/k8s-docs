---
title: Проверка NFS через PVC
description: Тестовый PVC и Pod, пересоздание Pod'а с сохранением файла, расширение и безопасная очистка.
---

В этой главе проверяется реальное монтирование NFS, а не только наличие StorageClass. Используйте исключительно учебные данные.

:::note[В этой главе]
**Нужно знать:** что такое PVC, PV и StorageClass (глава [NFS CSI](/technologies/storage/)).
**Узнаете:** как создать PVC и Pod, записать файл, пересоздать Pod и убедиться, что данные остались на NFS.
:::

## Перед началом

```bash
export KUBECONFIG="$PWD/inventory/.join/admin.conf"
kubectl get storageclass nfs-csi
kubectl -n kube-system get pods | grep csi-nfs
```

Убедитесь, что:

- NFS-сервер доступен с узлов;
- `nfs_server_ip` и `nfs_share_path` верны;
- export разрешает клиентов с `noresvport`;
- NFS CSI Pod'ы работают.

## 1. Создайте PVC и Pod

Сохраните как `storage-demo.yaml`:

```yaml title="storage-demo.yaml"
apiVersion: v1
kind: Namespace
metadata:
  name: storage-demo
---
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: data
  namespace: storage-demo
spec:
  accessModes:
    - ReadWriteOnce
  storageClassName: nfs-csi
  resources:
    requests:
      storage: 100Mi
---
apiVersion: v1
kind: Pod
metadata:
  name: storage-demo
  namespace: storage-demo
spec:
  containers:
    - name: app
      image: busybox:1.37.0
      command: ["sh", "-c", "sleep 3600"]
      volumeMounts:
        - name: data
          mountPath: /data
  volumes:
    - name: data
      persistentVolumeClaim:
        claimName: data
```

`ReadWriteOnce` здесь означает, что том может монтироваться одним узлом в режиме чтения/записи в рамках Kubernetes semantics. NFS технически допускает другие режимы, но для теста одного Pod'а достаточно RWO.

## 2. Примените и проверьте Binding

```bash
kubectl apply -f storage-demo.yaml
kubectl -n storage-demo get pvc
kubectl -n storage-demo get pod -o wide
kubectl get pv
```

Ожидается:

- PVC `data` в статусе `Bound`;
- созданный PV с claim на этот PVC;
- Pod `Running` после монтирования.

Пример вывода `kubectl -n storage-demo get pvc`:

```text
NAME   STATUS   VOLUME       CAPACITY   ACCESS MODES   STORAGECLASS   AGE
data   Bound    pvc-1a2b3c   100Mi      RWO            nfs-csi        15s
```

`Bound` — главный признак, что том создан и привязан. Пустой `VOLUME` или `Pending` означает, что provisioner не смог создать том.

Если PVC `Pending`, смотрите:

```bash
kubectl -n storage-demo describe pvc data
kubectl -n kube-system logs -l app=csi-nfs-controller --tail=100
```

Точный label selector controller проверьте по выводу `kubectl -n kube-system get pods --show-labels`, если команда ничего не возвращает.

## 3. Запишите учебный файл

```bash
kubectl -n storage-demo exec storage-demo -- \
  sh -c 'date > /data/persistent-test.txt && cat /data/persistent-test.txt'
```

Команда изменяет тестовый каталог на NFS. Вы должны увидеть текущую дату.

Проверьте монтирование внутри Pod'а:

```bash
kubectl -n storage-demo exec storage-demo -- df -h /data
kubectl -n storage-demo exec storage-demo -- mount | grep /data
```

## 4. Пересоздайте Pod

Удалите Pod, оставив PVC:

```bash
kubectl -n storage-demo delete pod storage-demo
```

Затем создайте Pod заново из того же файла. Если применить весь файл, PVC уже существует и не будет создан повторно:

```bash
kubectl apply -f storage-demo.yaml
kubectl -n storage-demo get pod
```

После запуска прочитайте файл:

```bash
kubectl -n storage-demo exec storage-demo -- cat /data/persistent-test.txt
```

То же содержимое доказывает, что данные пережили удаление Pod'а. Имя нового Pod'а здесь фиксировано манифестом, но volume всё равно подключается заново.

## 5. Расширьте заявку

Для NFS расширение меняет заявленную capacity, но не создаёт реальную квоту на сервере.

```bash
kubectl -n storage-demo patch pvc data \
  --type merge \
  -p '{"spec":{"resources":{"requests":{"storage":"200Mi"}}}}'
kubectl -n storage-demo get pvc data
kubectl -n storage-demo describe pvc data
```

Уменьшить размер обратно нельзя. На NFS-сервере всё равно проверяйте фактическое свободное место отдельно.

## 6. Поймите Retain перед очисткой

Удаление PVC не удалит данные на NFS из-за `reclaimPolicy: Retain`.

Проверьте PV перед удалением:

```bash
kubectl get pv
kubectl describe pv <ИМЯ-PV>
```

После удаления PVC PV обычно станет `Released`, сохраняя связь со старой заявкой. Он не обязан автоматически обслужить новый PVC.

## 7. Уберите учебный стенд

Если namespace используется только этой лабораторией:

```bash
kubectl delete namespace storage-demo
```

Это удалит Pod и PVC. Данные на NFS и связанный PV могут остаться по политике Retain.

Дальше действуйте осознанно:

- проверьте PV и claimRef;
- решите, нужны ли данные;
- при необходимости сохраните их;
- только потом очищайте PV и серверный каталог по принятой процедуре.

:::danger[Не удаляйте серверный каталог по шаблону]
Перед любыми операциями на NFS убедитесь, что путь относится именно к учебному тому. `rm -rf` на сервере необратимо удаляет данные и не является частью Kubernetes cleanup.
:::

## Типичные ошибки

### PVC Pending

Возможные причины:

- StorageClass не найден или не default, а имя в PVC другое;
- ошибка provisioner;
- CSI controller не Ready;
- недоступен Kubernetes API.

Начните с `describe pvc`.

### Pod ContainerCreating долго

Возможные причины:

- монтирование NFS не завершено;
- сетевой доступ к серверу;
- export или права;
- DNS;
- ошибка `mount.nfs`.

Смотрите события Pod'а и логи CSI node plugin на узле.

### Operation not permitted

Проверьте NFS export: клиент с `noresvport` может требовать `insecure` на сервере. Также проверьте `fsid=0` и путь NFSv4.

### Файл исчез после пересоздания

Проверьте, что новый Pod использует тот же PVC, а не новый emptyDir или другой PV. Сравните `spec.volumes`, `claimName`, PV и серверный путь.

## Проверьте себя

- Что доказало чтение файла после пересоздания Pod'а?
- Почему `100Mi` на NFS не является настоящей квотой?
- Что останется после удаления namespace при Retain?
- Какие логи нужны при Pending PVC и при ошибке монтирования?

<details>
<summary>Показать ответы</summary>

- **Чтение файла.** Данные записаны не в контейнер, а на NFS: после удаления Pod'а тот же PVC отдал то же содержимое.
- **`100Mi`.** NFS CSI не создаёт квоту на сервере; размер — только метаданные PV/PVC, реальный предел — свободное место экспорта.
- **После удаления namespace.** Pod и PVC исчезнут, PV перейдёт в `Released`, а данные в каталоге NFS останутся.
- **Логи.** При `Pending` — `describe pvc` и логи CSI controller; при ошибке монтирования — события Pod'а и логи CSI node plugin на узле.
</details>
