// Adapt the pinned Hexclave dashboard assets, never the auth container or the database.
import { createHash } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { Script } from 'node:vm';

const [source, out, project] = process.argv.slice(2);
if (!source || !out || resolve(source) === resolve(out) ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(project)) {
  throw new Error('Usage: bun build.mjs INPUT_CHUNKS OUTPUT_DIRECTORY PROJECT_UUID');
}
const target = JSON.stringify(project);
const read = name => readFile(new URL(name, import.meta.url), 'utf8');
const digest = data => createHash('sha256').update(data).digest('hex');
const hook = await read('counts.js');
const config = new Bun.Transpiler({ loader: 'jsx', tsconfig: { compilerOptions: { jsx: 'react' } } });
const components = config.transformSync(await read('projects.jsx'));
const css = JSON.stringify(await read('projects.css'));
const map = {};
await mkdir(out, { recursive: true });

async function adapt(filename, hash, transform) {
  let chunk = await readFile(join(source, filename), 'utf8');
  if (digest(chunk) !== hash) throw new Error('Review changed Hexclave asset ' + filename);
  function change(before, after) {
    if (chunk.split(before).length !== 2) throw new Error('Expected one occurrence of ' + before);
    chunk = chunk.replace(before, () => after);
  }
  transform(change);
  new Script(chunk);
  // Next.js streams byte-counted records. Keep replacement filenames the same length.
  const alias = 'pc' + digest(chunk).slice(0, 11) + '.js';
  if (alias.length !== filename.length) throw new Error('Mismatched filename lengths');
  await writeFile(join(out, alias), chunk);
  map[filename] = alias;
}

// The project's own authenticated client and internal metrics/user-counts reader are
// already available in the dashboard. Never embed a server key or an admin session.
await adapt('327j6t4-o_wpr.js', 'd5247bdbf976ed9b8c004a1b1a1a76dab8bf9189376840f0e9e3e94c73c763ee', change => {
  change('function ed(){', hook + components +
    `const pcComponents=projectComponents(u,${target},${css},accountCountHook(u,P.j));function ed(){`);
  change('return(0,t.jsxs)("div",{className:"flex-grow p-4",children:[en(s)',
    'return(0,t.jsx)(pcComponents.Frame,{projects:s,children:(0,t.jsxs)("div",{className:"flex-grow p-4",children:[en(s)');
  change('grid gap-4 grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 bg',
    'pc-grid grid gap-4 grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 bg');
  change('return(0,t.jsx)(v,{project:e,href:r,',
    `return e.id===${target}?(0,t.jsx)(pcComponents.Card,{project:e},e.id):(0,t.jsx)(v,{project:e,href:r,`);
  change('metricsError:E},e.id)})})]},e))]})}function eu', 'metricsError:E},e.id)})})]},e))]})})}function eu');
  change('e.displayName.toLowerCase().includes(c.toLowerCase())',
    `(e.id===${target}?"Panecast cmux DR2 "+e.displayName:e.displayName).toLowerCase().includes(c.toLowerCase())`);
});

await adapt('26bqt_2xkn11_.js', '1a7de2750b2e76e51b2054b4945b3d74dc1e29777a7cc94ea43fb3a843e724eb', change => {
  change('function e5({includeAnonymous:e,', hook + 'const pcUseCount=accountCountHook(r,h.j);function e5({includeAnonymous:e,');
  change('j=(0,h.t)(x,e,l),w=', `j=(0,h.t)(x,e,l),pcRead=pcUseCount(v===${target}?x:null,e),pcTotal=v===${target}?pcRead:j.total_users,w=`);
  change('Math.min(_.mau,j.total_users)', 'Math.min(_.mau,pcTotal??_.mau)');
  change('children:j.total_users.toLocaleString()', 'children:pcTotal===undefined?"…":pcTotal===null?"—":pcTotal.toLocaleString()');
  // The built-in total is inside a globe which does not render in narrow windows.
  const grid = '(0,t.jsxs)("div",{className:"grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4"';
  change(grid, `!ep&&v===${target}&&(0,t.jsxs)("a",{"data-panecast":"overview-users",href:"/projects/${project}/users",className:"flex items-center justify-between gap-2 text-sm font-semibold",style:{padding:"0 6px"},children:[(0,t.jsxs)("span",{children:["注册用户 ",pcTotal===undefined?"…":pcTotal===null?"—":pcTotal.toLocaleString()]}),"用户管理 →"]}),` + grid);
});

await adapt('1ai-srx1at8pm.js', 'f179945b09b0f111b2dd90e7097b7062583b0030dbc6f37c7ef396f66777f95f', change => {
  change('item:ai,onClick:t,href:', `item:e===${target}?{...ai,name:"用户管理 · Users"}:ai,onClick:t,href:`);
  const icon = '(0,u.jsx)(ar.N,{className:"h-4 w-4"})';
  change('className:"lg:hidden h-9 w-9 p-0 text-muted-foreground hover:text-foreground",children:' + icon,
    `"aria-label":n===${target}?"打开菜单":"Sidebar menu",className:"lg:hidden h-9 px-2",style:{gap:4},children:n===${target}?(0,u.jsxs)(u.Fragment,{children:[${icon},"菜单"]}):${icon}`);
  const logo = '(0,u.jsx)("div",{className:"lg:hidden",children:(0,u.jsx)(tU.f,{full:!0,height:24,href:"/projects"})})';
  change(logo, logo + `,n===${target}&&(0,u.jsx)("a",{href:"/projects/${project}/users","data-panecast":"header-users",className:"lg:hidden text-sm font-semibold whitespace-nowrap",style:{padding:"9px 6px"},children:"用户管理"})`);
});

const language = (await read('zh.js')) + '\n';
new Script(language);
const localeFile = 'pc' + digest(language).slice(0, 11) + '.js';
await writeFile(join(out, localeFile), language);
const translate = `    sub_filter '</head>' '<script defer src="/_next/static/chunks/${localeFile}"></script></head>';`;
const locations = [...Object.values(map), localeFile].map(name => `location = /_next/static/chunks/${name} {
    alias /opt/cmux-cloud-test/panecast-dashboard/${name};
    default_type application/javascript;
    add_header Cache-Control "public, max-age=31536000, immutable";
    add_header X-Content-Type-Options nosniff;
}`).join('\n');
function filters(names) {
  return [translate, ...names.map(name => `    sub_filter 'static/chunks/${name}' 'static/chunks/${map[name]}';`)].join('\n');
}
function route(path, names = []) {
  return `location ${path} {
    proxy_pass http://127.0.0.1:28101;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Host $host;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header Connection "";
    proxy_set_header Accept-Encoding "";
    proxy_read_timeout 60s;
    sub_filter_types text/x-component;
    sub_filter_once off;
${filters(names)}
}`;
}
// The existing regex for individual user profiles takes priority over this prefix.
const [list, overview, shell] = Object.keys(map);
await writeFile(join(out,'locations.conf'), [
  locations, route('= /projects',[list]), route('= /projects/' + project,[overview,shell]),
  route('/projects/' + project + '/', [shell]), route('/projects/'), route('/handler/'),
  route('/account-settings'), route('/team-settings'), ''
].join('\n'));
await writeFile(join(out, 'profile-zh.conf'), filters([shell]) + '\n');
map['zh.js'] = localeFile;
await writeFile(join(out,'map.json'), JSON.stringify(map,null,2) + '\n');
