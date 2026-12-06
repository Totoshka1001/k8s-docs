## Development

When starting the dev server, use background mode:

```
astro dev --background
```

Manage the background server with `astro dev stop`, `astro dev status`, and `astro dev logs`.

The site is configured with `base: '/k8s-docs'`, so the dev server serves pages under `http://localhost:4321/k8s-docs/`.

## Deployment

Pushing to `main` triggers `.github/workflows/deploy.yml`, which builds the site and publishes it to GitHub Pages: https://totoshka1001.github.io/k8s-docs/. The Pages source in the repository settings must be set to "GitHub Actions".

Internal links in `.md`/`.mdx` content are written root-relative without the base (`/operations/upgrade/`); `src/plugins/rehype-base-links.mjs` prepends `base` automatically. Links in frontmatter (e.g. hero `actions.link` in `index.mdx`) are not processed — include `/k8s-docs` in them manually.

## Documentation

Full documentation: https://docs.astro.build

Consult these guides before working on related tasks:

- [Adding pages, dynamic routes, or middleware](https://docs.astro.build/en/guides/routing/)
- [Working with Astro components](https://docs.astro.build/en/basics/astro-components/)
- [Using React, Vue, Svelte, or other framework components](https://docs.astro.build/en/guides/framework-components/)
- [Adding or managing content](https://docs.astro.build/en/guides/content-collections/)
- [Adding styles or using Tailwind](https://docs.astro.build/en/guides/styling/)
- [Supporting multiple languages](https://docs.astro.build/en/guides/internationalization/)
