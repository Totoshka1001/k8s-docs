// @ts-check
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import { rehypeBaseLinks } from './src/plugins/rehype-base-links.mjs';

const base = '/k8s-docs';

export default defineConfig({
	site: 'https://totoshka1001.github.io',
	base,
	markdown: {
		rehypePlugins: [[rehypeBaseLinks, base]],
	},
	integrations: [
		starlight({
			title: 'Kubernetes с нуля',
			description: 'Понятный учебник по Kubernetes и проекту k8s-proxmox-iac: от основ Linux и сетей до запуска и сопровождения кластера.',
			locales: {
				root: {
					label: 'Русский',
					lang: 'ru',
				},
			},
			customCss: ['./src/styles/custom.css'],
			tableOfContents: { minHeadingLevel: 2, maxHeadingLevel: 3 },
			sidebar: [
				{
					label: 'Начало пути',
					items: ['start/how-to-learn', 'start/architecture'],
				},
				{
					label: 'Необходимый фундамент',
					items: [
						'basics/virtualization',
						'basics/linux',
						'basics/networking',
						'basics/containers',
						'basics/kubernetes',
						'basics/manifests',
					],
				},
				{
					label: 'Технологии проекта',
					items: [
						'technologies/proxmox',
						'technologies/terraform',
						'technologies/ansible',
						'technologies/red-os',
						'technologies/kubeadm',
						'technologies/cilium',
						'technologies/helm',
						'technologies/gateway',
						'technologies/storage',
					],
				},
				{
					label: 'Развёртывание',
					items: [
						'deployment/prepare',
						'deployment/configure',
						'deployment/run',
						'deployment/verify',
					],
				},
				{
					label: 'Практика',
					items: ['practice/first-app', 'practice/storage-lab'],
				},
				{
					label: 'Эксплуатация',
					items: [
						'operations/scale-and-change',
						'operations/upgrade',
						'operations/upgrade-minor',
						'operations/upgrade-addons',
					],
				},
				{
					label: 'Диагностика и безопасность',
					items: ['operations/troubleshooting', 'operations/security'],
				},
				{
					label: 'Справочник',
					items: ['reference/project-map', 'reference/cheatsheet', 'reference/glossary'],
				},
			],
		}),
	],
});
