import {test} from 'node:test';import assert from 'node:assert/strict';
import {completedRscAbort} from '../qa/browser-network.mjs';
test('only a verified successful same-route RSC cancellation is observational, never an API or failed navigation',()=>{
 const fact={aborted:true,rsc:true,method:'GET',status:200,path:'/painel/proprietario',sameWebOrigin:true};
 assert.equal(completedRscAbort(fact,fact.path,true),true);
 for(const change of [{aborted:false},{rsc:false},{method:'POST'},{status:500},{status:0},{sameWebOrigin:false},{path:'/operations/sales'}])assert.equal(completedRscAbort({...fact,...change},fact.path,true),false);
 assert.equal(completedRscAbort(fact,fact.path,false),false);
});
