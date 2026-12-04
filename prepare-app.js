/* Prepares the Android app from the website files.
   Step 1:  node prepare-app.js web      -> builds the www folder (index.html + bundled fonts + Capacitor runtime)
   Step 2:  node prepare-app.js android  -> after "npx cap add android": icons, splash, version number
   The website file index.html is never changed. */
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const NAVY = '#22314A';
const root = __dirname;
const step = process.argv[2];

function copy(from, to){
  fs.mkdirSync(path.dirname(to), {recursive:true});
  fs.copyFileSync(from, to);
}

/* ---------- Step 1: web files ---------- */
function buildWeb(){
  const www = path.join(root, 'www');
  fs.rmSync(www, {recursive:true, force:true});
  fs.mkdirSync(path.join(www, 'fonts'), {recursive:true});

  // Fonts: copied from the npm font packages, so they work with no internet
  const fonts = [
    {family:'Source Serif 4', pkg:'source-serif-4', weights:[400,600,700]},
    {family:'IBM Plex Mono',  pkg:'ibm-plex-mono',  weights:[400,500,600]}
  ];
  const ranges = {
    'latin': 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD',
    'latin-ext': 'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF'
  };
  let css = '';
  fonts.forEach(f => f.weights.forEach(w => Object.keys(ranges).forEach(sub => {
    const file = f.pkg + '-' + sub + '-' + w + '-normal.woff2';
    const src = path.join(root, 'node_modules', '@fontsource', f.pkg, 'files', file);
    if(!fs.existsSync(src)) throw new Error('Font file missing: ' + file);
    copy(src, path.join(www, 'fonts', file));
    css += "@font-face{font-family:'" + f.family + "';font-style:normal;font-display:swap;font-weight:" + w +
           ";src:url('" + file + "') format('woff2');unicode-range:" + ranges[sub] + ";}\n";
  })));
  fs.writeFileSync(path.join(www, 'fonts', 'fonts.css'), css);

  // Capacitor runtime (lets the page talk to the phone for saving and sharing files)
  copy(path.join(root, 'node_modules', '@capacitor', 'core', 'dist', 'capacitor.js'), path.join(www, 'capacitor.js'));

  // index.html: use the bundled fonts instead of Google Fonts, and load the runtime
  let html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const imp = /@import url\('https:\/\/fonts\.googleapis\.com[^)]*\);/;
  if(!imp.test(html)) throw new Error('Google Fonts @import line not found in index.html');
  html = html.replace(imp, "@import url('fonts/fonts.css');");
  if(!html.includes('<script>')) throw new Error('No <script> tag found in index.html');
  html = html.replace('<script>', '<script src="capacitor.js"></script>\n<script>');   // first script tag only
  fs.writeFileSync(path.join(www, 'index.html'), html);
  console.log('www ready');
}

/* ---------- Step 2: Android files ---------- */
async function buildAndroid(){
  const res = path.join(root, 'android', 'app', 'src', 'main', 'res');
  if(!fs.existsSync(res)) throw new Error('android folder not found. Run "npx cap add android" first.');
  const logo = fs.readFileSync(path.join(root, 'logo.svg'));
  const fg = fs.readFileSync(path.join(root, 'icon-foreground.svg'));
  const render = (svg, size) => sharp(svg, {density: Math.max(72, Math.round(72 * size / 512 * 4))}).resize(size, size).png();

  // Launcher icons
  const launcher = {mdpi:48, hdpi:72, xhdpi:96, xxhdpi:144, xxxhdpi:192};
  const adaptive = {mdpi:108, hdpi:162, xhdpi:216, xxhdpi:324, xxxhdpi:432};
  for(const d of Object.keys(launcher)){
    const dir = path.join(res, 'mipmap-' + d);
    const n = launcher[d];
    await render(logo, n).toFile(path.join(dir, 'ic_launcher.png'));
    const circle = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="' + n + '" height="' + n + '"><circle cx="' + n/2 + '" cy="' + n/2 + '" r="' + n/2 + '"/></svg>');
    await sharp(await render(logo, n).toBuffer()).composite([{input: circle, blend:'dest-in'}]).png().toFile(path.join(dir, 'ic_launcher_round.png'));
    await render(fg, adaptive[d]).toFile(path.join(dir, 'ic_launcher_foreground.png'));
  }
  fs.writeFileSync(path.join(res, 'values', 'ic_launcher_background.xml'),
    '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">' + NAVY + '</color>\n</resources>\n');

  // Splash screen: navy with the logo in the middle (replaces every splash.png the template made)
  const logoPng = await render(logo, 512).toBuffer();
  const splashFiles = [];
  (function walk(dir){
    fs.readdirSync(dir, {withFileTypes:true}).forEach(e => {
      const p = path.join(dir, e.name);
      if(e.isDirectory()) walk(p); else if(e.name === 'splash.png') splashFiles.push(p);
    });
  })(res);
  for(const f of splashFiles){
    const meta = await sharp(f).metadata();
    const size = Math.round(Math.min(meta.width, meta.height) * 0.28);
    const icon = await sharp(logoPng).resize(size, size).toBuffer();
    await sharp({create:{width:meta.width, height:meta.height, channels:3, background:NAVY}})
      .composite([{input: icon, gravity:'center'}]).png().toFile(f + '.tmp');
    fs.renameSync(f + '.tmp', f);
  }
  // Android 12 and newer: splash background colour
  const stylesPath = path.join(res, 'values', 'styles.xml');
  let styles = fs.readFileSync(stylesPath, 'utf8');
  if(!styles.includes('windowSplashScreenBackground')){
    const marker = '<item name="android:background">@drawable/splash</item>';
    if(!styles.includes(marker)) throw new Error('styles.xml launch theme not found');
    styles = styles.replace(marker, marker + '\n        <item name="windowSplashScreenBackground">' + NAVY + '</item>');
    fs.writeFileSync(stylesPath, styles);
  }

  // Fingerprint permission
  const manifestPath = path.join(root, 'android', 'app', 'src', 'main', 'AndroidManifest.xml');
  let manifest = fs.readFileSync(manifestPath, 'utf8');
  if(!manifest.includes('USE_BIOMETRIC')){
    if(!manifest.includes('<!-- Permissions -->')) throw new Error('AndroidManifest.xml permissions marker not found');
    manifest = manifest.replace('<!-- Permissions -->', '<!-- Permissions -->\n    <uses-permission android:name="android.permission.USE_BIOMETRIC" />');
    fs.writeFileSync(manifestPath, manifest);
  }

  // Version number grows with every build so a new APK installs over the old one
  const run = parseInt(process.env.GITHUB_RUN_NUMBER || '1', 10) || 1;
  const gradlePath = path.join(root, 'android', 'app', 'build.gradle');
  let gradle = fs.readFileSync(gradlePath, 'utf8');
  gradle = gradle.replace(/versionCode\s+\d+/, 'versionCode ' + run).replace(/versionName\s+"[^"]*"/, 'versionName "1.' + run + '"');
  fs.writeFileSync(gradlePath, gradle);
  console.log('android ready, build number ' + run);
}

(async () => {
  if(step === 'web') buildWeb();
  else if(step === 'android') await buildAndroid();
  else { console.error('Use: node prepare-app.js web | android'); process.exit(1); }
})().catch(e => { console.error(e.message); process.exit(1); });
