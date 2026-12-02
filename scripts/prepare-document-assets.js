'use strict';
const fs=require('node:fs'),path=require('node:path');
const target=path.join(__dirname,'../src/vendor/documents');fs.mkdirSync(target,{recursive:true});
for(const [from,to] of [['pdfjs-dist/build/pdf.mjs','pdf.mjs'],['pdfjs-dist/build/pdf.worker.mjs','pdf.worker.mjs'],['mammoth/mammoth.browser.js','mammoth.js'],['pdfjs-dist/LICENSE','PDFJS-LICENSE'],['mammoth/LICENSE','MAMMOTH-LICENSE']])fs.copyFileSync(require.resolve(from),path.join(target,to));
for(const dir of ['cmaps','standard_fonts'])fs.cpSync(path.join(path.dirname(require.resolve('pdfjs-dist/package.json')),dir),path.join(target,dir),{recursive:true});
