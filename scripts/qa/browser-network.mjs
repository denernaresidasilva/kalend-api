// A cancelled successful RSC stream is benign only after the exact destination
// rendered and the authenticated Web identity was independently confirmed.
export function completedRscAbort(fact, destination, frontendVerified) {
 return frontendVerified===true && fact.aborted===true && fact.rsc===true &&
  fact.method==='GET' && fact.status===200 && fact.path===destination && fact.sameWebOrigin===true;
}
