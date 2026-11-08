import type { RawBodyRequest, INestApplication } from '@nestjs/common';
import { Body, Controller, Get, Post, Req } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import { request } from 'node:http';
import { gzipSync } from 'node:zlib';
@Controller()
class ParserProbe {
 @Get('alive') alive(){return {alive:true};}
 @Post('echo') echo(@Body() body:unknown,@Req() req:RawBodyRequest<Request>){return {body,raw:req.rawBody?.toString('hex')};}
}
describe('patched HTTP parser in an isolated loopback application',()=>{
 let app:INestApplication,port:number;
 beforeAll(async()=>{const module=await Test.createTestingModule({controllers:[ParserProbe]}).compile();app=module.createNestApplication({rawBody:true,logger:false});await app.listen(0,'127.0.0.1');port=app.getHttpServer().address().port;});
 afterAll(async()=>{await app.close();});
 async function call(path:string,body?:Buffer,encoding?:string){return new Promise<{status:number;body:string}>((resolve,reject)=>{
  const req=request({hostname:'127.0.0.1',port,path,method:body?'POST':'GET',headers:body?{'Content-Type':'application/json','Content-Length':String(body.length),...(encoding?{'Content-Encoding':encoding}:{})}:{}},response=>{let text='';response.setEncoding('utf8');response.on('data',chunk=>text+=chunk);response.on('end',()=>resolve({status:response.statusCode!,body:text}));});req.on('error',reject);req.end(body);
 });}
 it('preserves exact raw webhook bytes and handles valid gzip JSON',async()=>{
  const plain=Buffer.from('{ "event" : "QA_WEBHOOK" }');const normal=await call('/echo',plain);expect(normal.status).toBe(201);expect(JSON.parse(normal.body).raw).toBe(plain.toString('hex'));
  const zipped=await call('/echo',gzipSync(plain),'gzip');expect(zipped.status).toBe(201);expect(JSON.parse(zipped.body).body).toEqual({event:'QA_WEBHOOK'});
 });
 it('rejects malformed compressed trailing bytes and stays alive for the next request',async()=>{
  const bad=Buffer.concat([gzipSync(Buffer.from('{"ok":true}')),Buffer.from([0x1f,0x8b,0,0,0])]);
  const response=await call('/echo',bad,'gzip');expect(response.status).toBeGreaterThanOrEqual(400);expect(response.status).toBeLessThan(500);
  await new Promise(resolve=>setImmediate(resolve));expect((await call('/alive')).status).toBe(200);
 });
 it('rejects oversized input while continuing to serve healthy requests',async()=>{
  expect((await call('/echo',Buffer.from(JSON.stringify({text:'a'.repeat(120000)})))).status).toBe(413);expect((await call('/alive')).status).toBe(200);
 });
});
