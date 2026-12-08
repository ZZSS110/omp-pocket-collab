// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { readFile, mkdtemp, mkdir, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";
import { z } from "zod";

// Don't launch OMP: package discovery imports these same default extension entry points.
// On its own, registration may register hooks/tools, but must not start a daemon or a share.
test("one local package link registers upstream /mobile and opt-in /mobile-live",async t=>{
  const src=fileURLToPath(new URL("../",import.meta.url)), temp=await mkdtemp(join(tmpdir(),"omp-link-"));
  t.after(()=>rm(temp,{recursive:true,force:true}));
  const mods=join(temp,"node_modules"),link=join(mods,"omp-mobile-workspace");await mkdir(mods);
  // OMP links a local package into its plugin discovery tree. This test does not run OMP CLI.
  await symlink(src,link,process.platform==="win32"?"junction":"dir");
  const root=pathToFileURL(link+"/"),manifest=JSON.parse(await readFile(new URL("package.json",root),"utf8"));
  assert.equal(manifest.private,true);
  assert.deepEqual(manifest.omp.extensions,["./daemon/src/omp-extension.mjs","./omp-live-extension/index.mjs"]);
  const commands=new Set();const api={zod:z,on(){},registerCommand:(n)=>{assert.ok(!commands.has(n));commands.add(n);},registerTool(){}};
  for(const target of manifest.omp.extensions)(await import(new URL(target,root))).default(api);
  assert.deepEqual([...commands].sort(),["mobile","mobile-live"]);
});
