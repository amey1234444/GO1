import {readdirSync} from 'node:fs';import {join} from 'node:path';import {execFileSync} from 'node:child_process';
for(const dir of ['api','server','worker'])for(const file of readdirSync(dir))if(file.endsWith('.js'))execFileSync(process.execPath,['--check',join(dir,file)],{stdio:'inherit'});
