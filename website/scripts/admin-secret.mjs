import {randomBytes,pbkdf2Sync} from 'node:crypto';
// Supply password through stdin. Never accept it as a command-line argument or commit it.
const chunks=[];for await(const chunk of process.stdin)chunks.push(chunk);
const password=Buffer.concat(chunks).toString().replace(/\r?\n$/,'');
if(password.length<12||password.length>256)throw Error('Password must be 12–256 characters');
const salt=randomBytes(24).toString('base64url');
console.log('ADMIN_USER=LastMonarch');console.log('ADMIN_PASSWORD_SALT='+salt);console.log('ADMIN_PASSWORD_HASH='+pbkdf2Sync(password,salt,100000,32,'sha256').toString('base64url'));
