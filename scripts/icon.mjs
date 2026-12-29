import sharp from 'sharp';
const tile = (y, fill, extra = '') => `<g transform="translate(256 ${y})"><path d="M0 -92 172 0 0 92 -172 0Z" fill="${fill}"/>${extra}</g>`;
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><defs>
<linearGradient id="b" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#26292d"/><stop offset="1" stop-color="#0e0f11"/></linearGradient>
<linearGradient id="t" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffb27a"/><stop offset="1" stop-color="#d9692f"/></linearGradient></defs>
<rect x="16" y="16" width="480" height="480" rx="108" fill="url(#b)" stroke="#3a3e44" stroke-width="4"/>
${tile(340, '#565c64')}${tile(272, '#0e0f11')}${tile(264, '#a9b0b8')}${tile(196, '#0e0f11')}
${tile(186, 'url(#t)', '<path d="M-86 -46 86 46M86 -46 -86 46" stroke="#0e0f11" stroke-width="10" opacity=".55"/>')}</svg>`;
await sharp(Buffer.from(svg)).resize(512).png().toFile('build/icon.png');
await sharp(Buffer.from(svg)).resize(256).png().toFile('src/renderer/public/icon.png');
