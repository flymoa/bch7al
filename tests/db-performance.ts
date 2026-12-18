// Isolated synthetic data; never opens the phone's database.
// npm run test:db-performance. Timings are Node/CI results, not Android benchmarks.
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import * as D from '../src/db';

async function main() {
  for (const n of [1000, 10000, 50000, 100000, 500000]) {
    const raw = new DatabaseSync(':memory:');
    const db: any = {
      async execAsync(sql: string) { raw.exec(sql); },
      async runAsync(sql: string, params: any[] = []) { const r = raw.prepare(sql).run(...params); return {lastInsertRowId:Number(r.lastInsertRowid),changes:Number(r.changes)}; },
      async getAllAsync(sql: string, params: any[] = []) { return raw.prepare(sql).all(...params).map(r=>({...r})); },
      async getFirstAsync(sql: string, params: any[] = []) { const r=raw.prepare(sql).get(...params); return r?{...r}:null; },
      async withTransactionAsync(fn:()=>Promise<void>) { raw.exec('BEGIN'); try {await fn();raw.exec('COMMIT');}catch(e){raw.exec('ROLLBACK');throw e;} },
    };
    await D.onOpen(db);
    raw.exec('BEGIN');
    raw.exec("INSERT INTO stores(id,name,key) VALUES (1,'Test','test')");
    const product=raw.prepare('INSERT INTO products(id,name,key,unit) VALUES (?,?,?,?)');
    const alias=raw.prepare('INSERT INTO aliases(key,product_id) VALUES (?,?)');
    const trip=raw.prepare('INSERT INTO trips(id,store_id,date,stamp) VALUES (?,1,?,0)');
    const item=raw.prepare('INSERT INTO items(trip_id,product_id,qty,unit_price,promo) VALUES (?,?,1,10,0)');
    const size=Math.min(1000,Math.max(100,Math.floor(n/10)));
    for(let i=1;i<=size;i++){product.run(i,'Produit test '+i,'produit test '+i,'pièce');alias.run('libelle test '+i,i);}
    for(let i=0;i<n;i++){const tid=Math.floor(i/25)+1;if(i%25===0)trip.run(tid,'2026-11-'+String((tid%28)+1).padStart(2,'0'));item.run(tid,(i%size)+1);}
    raw.exec('COMMIT');
    const results:Record<string,number>={};
    async function time<T>(label:string,fn:()=>Promise<T>){const start=performance.now();const value=await fn();results[label]=Math.round((performance.now()-start)*100)/100;return value;}
    assert.equal((await time('exact_alias_ms',()=>D.findProduct(db,'libelle test 1')))?.id,1);
    assert.ok((await time('search_ms',()=>D.listProducts(db,'libelle test 1','recent',30))).length>0);
    assert.equal((await time('catalog_ms',()=>D.listProducts(db,'','recent',500))).length,Math.min(size,500));
    const page1=await time('page1_ms',()=>D.listProducts(db,'','recent',60,0));
    const page2=await time('page2_ms',()=>D.listProducts(db,'','recent',60,60));
    assert.equal(new Set([...page1,...page2].map(p=>p.id)).size,Math.min(size,120));
    assert.equal(await D.countCatalog(db),size);
    const lastPage=await D.listProducts(db,'','name',60,Math.floor((size-1)/60)*60);
    assert.equal(lastPage.length,(size-1)%60+1);
    const targeted=await time('page_sparks_ms',()=>D.recentPrices(db,8,page1.map(p=>p.id)));
    assert.equal(Object.keys(targeted).length,page1.length);
    const sparks=await time('sparks_ms',()=>D.recentPrices(db));
    assert.equal(Object.values(sparks).reduce((sum,arr)=>sum+arr.length,0),Math.min(n,size*8));
    assert.equal((await time('month_ms',()=>D.monthSummary(db,'2026-11'))).total,n*10);
    const stats = await time('month_stats_ms',()=>D.monthStats(db,'2026-11'));
    assert.equal(stats.total,n*10);
    assert.equal((await time('month_recap_ms',()=>D.monthRecap(db,'2026-11',stats))).total,n*10);
    await D.addListItem(db,'libelle test 1');
    assert.equal((await time('list_ms',()=>D.listPlan(db, '2026-12-01'))).lines[0].best?.price,10);
    assert.equal((await time('save_ms',()=>D.saveTrip(db,{store:'Test',date:'2026-12-01',items:[{name:'Produit test 1',unit:'pièce',qty:2,unitPrice:11}]})))>0,true);
    // Full backup/restore on a representative 10k-row fixture (larger scenarios benchmark hot paths).
    if(n===10000 || n===50000){
      const beforeMonth=await D.monthSummary(db,'2026-11');
      const beforeList=await D.listPlan(db, '2026-12-01');
      const beforeProduct=await D.findProduct(db,'libelle test 1');
      const beforeHistory=await D.productHistory(db,beforeProduct!.id);
      const backup=await time('export_ms',()=>D.exportCsv(db));assert.equal(backup.rows,n+1);
      let progress=0;
      await time('restore_ms',()=>D.importCsv(db,backup.csv,(done,total)=>{assert.ok(done>=progress&&done<=total);progress=done;}));
      assert.equal(progress,n+1);
      assert.equal((await D.counts(db)).items,n+1);
      const restored=await D.findProduct(db,'libelle test 1');
      assert.equal(restored?.name,'Produit test 1');
      assert.deepEqual(await D.productHistory(db,restored!.id),beforeHistory);
      assert.deepEqual(await D.monthSummary(db,'2026-11'),beforeMonth);
      const afterList=await D.listPlan(db, '2026-12-01');
      assert.deepEqual(afterList.stores,beforeList.stores);
    }
    console.log(JSON.stringify({syntheticPurchaseRows:n, ...results}));
    raw.close();
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
