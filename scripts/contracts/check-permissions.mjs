// X-PERM-001/002: permission names must agree across consumer UI, backend enums and the seed.
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p) => readFileSync(resolve(root, p), "utf8");
const strings = (text) => [...text.matchAll(/(['"])([^'"]+)\1/g)].map((m) => m[2]);
const enumValues = (text) =>
  [...text.matchAll(/=\s*(['"])([^'"]+)\1/g)].map((m) => m[2]);
const seedArray = (text, name) => {
  const m = text.match(new RegExp(`const ${name} = \\[([\\s\\S]*?)\\];`));
  if (!m) throw new Error(`seed array ${name} not found`);
  return strings(m[1]);
};
// Consumer permissions come from the catalogue (backend/src/common/features/permission-catalog.ts): the POS ones are
// the `pos('<action>', ...)` entries and match the ConsumerPermission enum; the dotted group keys are the
// GroupPermission object. The seed and the migrations take every row from that catalogue.
const catalogPos = (text) => [...text.matchAll(/\bpos\(\s*(['"])([^'"]+)\1/g)].map((m) => m[2]);
const catalogGroups = (text) => {
  const m = text.match(/export const GroupPermission = \{([\s\S]*?)\} as const;/);
  if (!m) throw new Error("GroupPermission object not found in the permission catalogue");
  return objectValues(m[1]);
};
const objectValues = (text) =>
  [...text.matchAll(/:\s*(['"])([^'"]+)\1/g)].map((m) => m[2]);

const seed = read("backend/prisma/seed.ts");
const catalog = read("backend/src/common/features/permission-catalog.ts");
const consumerEnum = enumValues(read("backend/src/auth/enums/consumerPermissions.enum.ts"));
const sets = {
  consumerUi: objectValues(read("consumer/src/constants/permissions.ts")),
  consumerEnum,
  consumerCatalog: [...catalogPos(catalog), ...catalogGroups(catalog)],
  consumerEnumAndGroups: [...consumerEnum, ...catalogGroups(catalog)],
  adminEnum: enumValues(read("backend/src/auth/enums/adminPermissions.enum.ts")),
  adminSeed: seedArray(seed, "adminPermissions"),
};

let failed = false;
const compare = (id, aName, bName) => {
  const a = new Set(sets[aName]);
  const b = new Set(sets[bName]);
  const onlyA = [...a].filter((x) => !b.has(x));
  const onlyB = [...b].filter((x) => !a.has(x));
  if (onlyA.length || onlyB.length) {
    failed = true;
    console.error(`${id} FAIL ${aName} vs ${bName}: only in ${aName}=[${onlyA}] only in ${bName}=[${onlyB}]`);
  } else {
    console.log(`${id} ok ${aName} == ${bName} (${a.size})`);
  }
};
compare("X-PERM-001", "consumerUi", "consumerEnumAndGroups");
compare("X-PERM-001", "consumerEnumAndGroups", "consumerCatalog");
if (!/PERMISSION_CATALOG\.map\(\(p\) => p\.action\)/.test(seed)) {
  failed = true;
  console.error("X-PERM-001 FAIL the seed no longer takes consumer permissions from PERMISSION_CATALOG");
} else {
  console.log("X-PERM-001 ok seed uses PERMISSION_CATALOG");
}
compare("X-PERM-002", "adminEnum", "adminSeed");
process.exit(failed ? 1 : 0);
