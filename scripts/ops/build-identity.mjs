import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const sha=process.argv[2];
if(!/^[a-f0-9]{40}$/.test(sha??''))throw Error('EXPLICIT_FULL_RELEASE_SHA_REQUIRED');
const identity={revision:sha,contractVersion:1,unitScopeVersion:1,clubFundingVersion:1,saasAmendmentsVersion:1,lockSha256:createHash('sha256').update(readFileSync('package-lock.json')).digest('hex')};
writeFileSync('dist/release.json',JSON.stringify(identity));
