// Existing Gmail account + App Password: no SMS account, custom domain or paid mail plan.
export async function sendEmail(env,to,code){
 if(!env.GMAIL_USER||!env.GMAIL_APP_PASSWORD||!env.GMAIL_USER.endsWith('@gmail.com'))throw Error('Configure a Gmail sender and App Password');
 const {default:nodemailer}=await import('nodemailer');
 const transport=nodemailer.createTransport({host:'smtp.gmail.com',port:465,secure:true,auth:{user:env.GMAIL_USER,pass:env.GMAIL_APP_PASSWORD},connectionTimeout:10000,greetingTimeout:10000,socketTimeout:15000});
 try{await transport.sendMail({disableFileAccess:true,disableUrlAccess:true,from:{name:'GO1',address:env.GMAIL_USER},to:{address:to},subject:'Your GO1 verification code',text:`Your GO1 verification code is ${code}. It expires in five minutes. If you did not request it, ignore this email.`});}finally{transport.close();}
}
