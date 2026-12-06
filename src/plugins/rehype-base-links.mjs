// Astro не добавляет `base` к корневым ссылкам, написанным вручную
// в .md/.mdx файлах (/page/ → /k8s-docs/page/), — этот плагин делает это за него.

function visit(node, base) {
	const props = node.properties;
	if (props) {
		for (const key of ['href', 'src']) {
			const value = props[key];
			if (
				typeof value === 'string' &&
				value.startsWith('/') &&
				!value.startsWith('//') &&
				value !== base &&
				!value.startsWith(`${base}/`)
			) {
				props[key] = base + value;
			}
		}
	}
	if (node.children) {
		for (const child of node.children) {
			visit(child, base);
		}
	}
}

export function rehypeBaseLinks(base) {
	return function transformer(tree) {
		visit(tree, base);
	};
}
