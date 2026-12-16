// Build a self-contained, offline design preview without replacing the deployed SPA.
import { build } from 'esbuild'
import { mkdir, readFile, writeFile } from 'node:fs/promises'

const { outputFiles } = await build({
  entryPoints: ['src/postpilot/main.jsx'],
  bundle: true, minify: true, write: false, outfile: 'dist/preview.js',
  jsx: 'automatic', loader: { '.svg': 'dataurl' },
  define: { 'process.env.NODE_ENV': '"production"' },
})
const asset = ext => outputFiles.find(file => file.path.endsWith(ext)).text
const icon = await readFile('public/favicon.svg', 'base64')
const html = (await readFile('postpilot.html', 'utf8'))
  .replace('/favicon.svg', 'data:image/svg+xml;base64,' + icon)
  .replace('</head>', () => '<style>' + asset('.css') + '</style></head>')
  .replace(/<script .*?<\/script>/, () => '<script>' + asset('.js').replaceAll('</script', '<\\/script') + '</script>')
await mkdir('dist', { recursive: true })
await writeFile('dist/PostPilot.html', html)
