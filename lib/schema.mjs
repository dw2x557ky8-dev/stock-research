// Copied from macro-dashboard lib/schema.mjs so both apps check JSON the same way.
// Dependency-free evaluator for the JSON Schema keywords used by this package.
// Unknown schema keywords are rejected at compilation, never silently ignored.
export function validateSchema(value, schema) {
  const errors=[];
  const keywords=new Set(['$schema','$id','title','description','$defs','$ref','type','required','properties','additionalProperties','items','enum','const','pattern','minimum','exclusiveMinimum','minLength','minItems','maxItems','uniqueItems']);
  function checkSchema(s){for(const k of Object.keys(s))if(!keywords.has(k))throw Error(`Unsupported schema keyword ${k}`);for(const v of Object.values(s.properties||{}))checkSchema(v);for(const v of Object.values(s.$defs||{}))checkSchema(v);if(s.items)checkSchema(s.items);}
  checkSchema(schema);
  function visit(v,s,p){
    if(s.$ref){let r=schema;for(const part of s.$ref.split('/').slice(1))r=r?.[part];if(!r)throw Error(`Unresolved schema ref ${s.$ref}`);return visit(v,r,p);}
    const fail=m=>errors.push(`${p}: ${m}`);
    if(s.type){const ok=s.type==='object'?v!==null&&typeof v==='object'&&!Array.isArray(v):s.type==='array'?Array.isArray(v):s.type==='integer'?Number.isInteger(v):s.type==='number'?typeof v==='number'&&Number.isFinite(v):typeof v===s.type;if(!ok){fail(`expected ${s.type}`);return;}}
    if('const'in s&&JSON.stringify(v)!==JSON.stringify(s.const))fail(`expected constant ${JSON.stringify(s.const)}`);
    if(s.enum&&!s.enum.some(x=>JSON.stringify(x)===JSON.stringify(v)))fail('invalid enum value');
    if(typeof v==='number'){if(!Number.isFinite(v))fail('nonfinite value');if(s.minimum!==undefined&&v<s.minimum)fail('below minimum');if(s.exclusiveMinimum!==undefined&&v<=s.exclusiveMinimum)fail('below exclusive minimum');}
    if(typeof v==='string'){if(s.minLength!==undefined&&v.trim().length<s.minLength)fail('empty required text');if(s.pattern&&!new RegExp(s.pattern).test(v))fail('pattern mismatch');}
    if(Array.isArray(v)){if(s.minItems!==undefined&&v.length<s.minItems)fail('too few entries');if(s.maxItems!==undefined&&v.length>s.maxItems)fail('too many entries');if(s.uniqueItems&&new Set(v.map(x=>JSON.stringify(x))).size!==v.length)fail('duplicate entries');if(s.items)v.forEach((x,i)=>visit(x,s.items,`${p}[${i}]`));}
    if(v!==null&&typeof v==='object'&&!Array.isArray(v)){for(const k of s.required||[])if(!(k in v))fail(`missing required ${k}`);for(const [k,x]of Object.entries(v)){if(s.properties?.[k])visit(x,s.properties[k],`${p}.${k}`);else if(s.additionalProperties===false)fail(`unknown property ${k}`);}}
  }
  visit(value,schema,'$');return errors;
}
