/**
 * Empacotador de Arquivo Único Portátil (FDP-18-Portatil.html)
 * Junta HTML + CSS + todos os scripts e 416 cartas em 1 único arquivo .html
 * para mandar direto pelo WhatsApp / Telegram / AirDrop e abrir offline em qualquer celular!
 */

const fs = require('fs');
const path = require('path');

const pub = path.join(__dirname, 'public');
let html = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(pub, 'css', 'styles.css'), 'utf8');

const scripts = [
  'cards-data.js',
  'qrcode-offline.js',
  'sfx.js',
  'game-engine.js',
  'transport.js',
  'app.js'
]
  .map((f) => fs.readFileSync(path.join(pub, 'js', f), 'utf8'))
  .join('\n\n');

// Remove links externos de manifest/icons/css e injeta tudo inline
html = html
  .replace(/<link rel="manifest"[^>]*>\s*/g, '')
  .replace(/<link rel="icon"[^>]*>\s*/g, '')
  .replace(/<link rel="apple-touch-icon"[^>]*>\s*/g, '')
  .replace(/<link rel="stylesheet" href="\.\/css\/styles\.css"\s*\/?>/, () => `<style>\n${css}\n</style>`)
  .replace(/<a[^>]*id="btn-download-portable"[^>]*>[\s\S]*?<\/a>/, '')
  .replace(
    /<script src="\.\/js\/cards-data\.js"><\/script>[\s\S]*?<script src="\.\/js\/app\.js"><\/script>/,
    () => `<script>\n${scripts}\n</script>`
  );

const outPath = path.join(pub, 'FDP-18-Portatil.html');
fs.writeFileSync(outPath, html, 'utf8');
console.log('Gerado:', outPath, 'Tamanho:', Math.round(fs.statSync(outPath).size / 1024), 'KB');
