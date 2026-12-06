# Kubernetes с нуля

Учебник и база знаний по проекту `k8s-proxmox-iac`: Proxmox VE, РЕД ОС 8, Terraform, Ansible, kubeadm, Cilium, Envoy Gateway и NFS CSI.

Сайт построен на [Astro](https://astro.build) и [Starlight](https://starlight.astro.build). Контент находится в `src/content/docs`, порядок разделов задаётся в `astro.config.mjs`.

## Локальный запуск

Требуется актуальный Node.js LTS и npm. В этом рабочем каталоге также есть локальный Node.js в `.tools/node`.

Если Node.js установлен глобально:

```bash
npm install
npm run dev
```

Git Bash (MINGW64) с локальным Node.js:

```bash
export PATH="$PWD/.tools/node:$PATH"
npm run dev
```

PowerShell с локальным Node.js:

```powershell
$env:Path = "$PWD\.tools\node;$env:Path"
npm run dev
```

Откройте `http://localhost:4321`.

### Если локальный Node.js не запускается

В Git Bash не используйте Windows-путь с обратными слэшами без кавычек:

```bash
.\.tools\node\npm.cmd run dev
```

Bash интерпретирует `\` как escape-символ, поэтому такая команда превращается примерно в `..toolsnodenpm.cmd` и завершается ошибкой `command not found`.

Прямой запуск `.tools/node/npm.cmd` из MINGW64 также может завершиться ошибкой:

```text
'"node"' is not recognized as an internal or external command
```

Это происходит потому, что стандартный `npm.cmd` не смог корректно найти `node.exe` по локальному пути с кириллицей. Надёжный вариант — добавить каталог локального Node.js в `PATH` и вызвать обычный `npm`:

```bash
export PATH="$PWD/.tools/node:$PATH"
npm run dev
```

Или одной строкой:

```bash
export PATH="$PWD/.tools/node:$PATH" && npm run dev
```

В новой сессии Git Bash переменную `PATH` нужно установить снова.

## Сборка

```bash
npm run build
npm run preview
```

Готовый статический сайт появится в `dist`. Для публикации содержимое этого каталога можно разместить на любом статическом хостинге. Если сайт будет опубликован не в корне домена, дополнительно настройте `site` и `base` в `astro.config.mjs`.

## Структура учебника

- **Начало пути** — маршрут обучения и общая архитектура.
- **Необходимый фундамент** — ВМ, Linux, сети, контейнеры и основные объекты Kubernetes.
- **Технологии проекта** — назначение и причины выбора каждого компонента.
- **Развёртывание** — подготовка, настройка, запуск и проверка.
- **Практика** — первое приложение и постоянное хранилище.
- **Эксплуатация** — масштабирование и обновления.
- **Диагностика и безопасность** — поиск неисправностей и обращение с секретами.
- **Справочник** — карта репозитория, команды и термины.

Команды для Proxmox и Kubernetes в учебнике предназначены для учебного стенда. Перед запуском проверяйте адреса, имена и значения переменных в своей инфраструктуре.
