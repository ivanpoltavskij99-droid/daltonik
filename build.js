// Собирает один файл dist/daltonik.html (CSS + JS внутри). Запуск: node build.js
import fs from 'node:fs';
const pub = (f) => fs.readFileSync(new URL(`./public/${f}`, import.meta.url), 'utf8');
let html = pub('index.html');
const css = pub('style.css');
const scenes = pub('scenes.js').replace(/^export (class|function|const)/gm, '$1')
  + '\nwindow.__scenes = { MenuStage, DefuserStage, IntelStage, setFpsHook, setQualityPref };\n';
const strip = (t) => t.replace(/^import .*;\s*$/gm, '').replace(/^export \{[^}]*\};\s*$/gm, '').replace(/^export /gm, '');
const local = `${strip(fs.readFileSync(new URL('./puzzle.js', import.meta.url), 'utf8'))}\n${strip(fs.readFileSync(new URL('./bot.js', import.meta.url), 'utf8'))}\n${strip(pub('offline.js'))}\nwindow.__local = { createLocalServer };\n`;
const app = pub('app.js')
  .replace(/\/\*SCENES_LOADER\*\/.*\n/, 'Scenes = window.__scenes || null;\n')
  .replace(/\/\*LOCAL_LOADER\*\/.*\n/, 'Local = window.__local || null;\n');
const server = process.argv[2] || '';
html = html
  .replace('<link rel="stylesheet" href="/style.css">', `<style>\n${css}\n</style>\n<script>window.DALTONIK_SERVER=${JSON.stringify(server)};</script>`)
  .replace('<script type="module" src="/app.js"></script>', () => `<script type="module">\n${scenes}\n</script>\n<script type="module">\n${local}\n</script>\n<script type="module">\n${app}\n</script>`);
fs.mkdirSync(new URL('./dist/', import.meta.url), { recursive: true });
fs.writeFileSync(new URL('./dist/daltonik.html', import.meta.url), html);
console.log('dist/daltonik.html', Math.round(html.length / 1024), 'KB', server ? `(сервер: ${server})` : '(без сервера: работает «Гость» → офлайн-игра с Лисой; для онлайна: node build.js https://ваш-сервер)');
