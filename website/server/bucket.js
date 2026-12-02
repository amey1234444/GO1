import {getSignedUrl} from '@aws-sdk/s3-request-presigner';
import {S3Client,GetObjectCommand,PutObjectCommand,DeleteObjectCommand,ListObjectsV2Command,HeadObjectCommand,CreateMultipartUploadCommand,UploadPartCommand,CompleteMultipartUploadCommand,AbortMultipartUploadCommand} from '@aws-sdk/client-s3';
export function bucket(env){
 const client=new S3Client({region:env.S3_REGION||'auto',endpoint:env.S3_ENDPOINT,credentials:{accessKeyId:env.S3_ACCESS_KEY_ID,secretAccessKey:env.S3_SECRET_ACCESS_KEY}});
 const send=(Command,input)=>client.send(new Command({Bucket:env.S3_BUCKET,...input}));
 return {
 signedDownload:(key,filename)=>getSignedUrl(client,new GetObjectCommand({Bucket:env.S3_BUCKET,Key:key,ResponseContentDisposition:`attachment; filename="${filename.replace(/[^a-zA-Z0-9._-]/g,"_")}"`}),{expiresIn:60}),
 async get(key,options={}){try{const range=options.range?.get?.('range');const r=await send(GetObjectCommand,{Key:key,...(range?{Range:range}:{})});const bytes=await r.Body.transformToByteArray();const result={body:bytes,size:r.ContentLength,httpEtag:r.ETag,json:async()=>JSON.parse(new TextDecoder().decode(bytes))};if(r.ContentRange){const [,start,end,total]=r.ContentRange.match(/bytes (\d+)-(\d+)\/(\d+)/);result.size=Number(total);result.range={offset:Number(start),length:Number(end)-Number(start)+1};}return result;}catch(e){if(e.$metadata?.httpStatusCode===404)return null;throw e;}},
 async put(key,value){return send(PutObjectCommand,{Key:key,Body:value});},
 async delete(key){return send(DeleteObjectCommand,{Key:key});},
 async head(key){try{const r=await send(HeadObjectCommand,{Key:key});return{size:r.ContentLength};}catch(e){if(e.$metadata?.httpStatusCode===404)return null;throw e;}},
 async list({prefix,limit,cursor}){const r=await send(ListObjectsV2Command,{Prefix:prefix,MaxKeys:limit,ContinuationToken:cursor});return{objects:(r.Contents||[]).map(x=>({key:x.Key})),truncated:r.IsTruncated,cursor:r.NextContinuationToken};},
 async createMultipartUpload(key,options={}){const r=await send(CreateMultipartUploadCommand,{Key:key,ContentType:options.httpMetadata?.contentType,Metadata:options.customMetadata});return{uploadId:r.UploadId};},
 resumeMultipartUpload(key,uploadId){const base={Key:key,UploadId:uploadId};return{async uploadPart(number,body){const bytes=new Uint8Array(await new Response(body).arrayBuffer());const r=await send(UploadPartCommand,{...base,PartNumber:number,Body:bytes});return{partNumber:number,etag:r.ETag};},complete:parts=>send(CompleteMultipartUploadCommand,{...base,MultipartUpload:{Parts:parts.map(p=>({PartNumber:p.partNumber,ETag:p.etag}))}}),abort:()=>send(AbortMultipartUploadCommand,base)};}
 };
}
