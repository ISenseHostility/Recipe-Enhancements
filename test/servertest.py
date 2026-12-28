#!/usr/bin/env python3
"""Runs the built jars on real Minecraft servers and checks that every recipe works.

    ./gradlew build
    python3 test/servertest.py --accept-eula                        every version on every loader
    python3 test/servertest.py --accept-eula --mc 26.4.1,1.20.1     only these Minecraft versions
    python3 test/servertest.py --accept-eula --loader fabric        only this loader
    python3 test/servertest.py --clashes-only                       no servers, see 1 below

For every Minecraft version in versions/*/target.properties (curseforge_game_versions):
 1. No recipe may take the same ingredients in the same shape as another recipe, vanilla's included, and give
    something else, unless it replaces that recipe.
 2. On each loader's server the mod has to load without errors, and every recipe has to give the right item and
    amount. Recipes that take a tag are made with every vanilla item in it. What's expected comes from src/, so this
    covers the conversion to older versions as well.

The servers craft in Crafter blocks and smelt in furnaces, set up through the console. Minecraft 1.20.1 has no Crafter,
so a small mod (craftcheck/) looks up the recipes there.

Needs Python 3.9 or newer and the Java versions Minecraft needs (17 for 1.20.1, 21 for 1.21.1, 25 for 26.x), found
through JAVA_HOME_17 and so on, JAVA_HOME, /usr/lib/jvm or the PATH. Everything is downloaded to build/servertest,
which takes about 5 GB for all versions. Each server's output is in its folder there, in test.log.
"""
import argparse
import concurrent.futures
import glob
import io
import itertools
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.request
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WORK = os.path.join(ROOT, 'build', 'servertest')
MOD = 'recipe_enhancements'
COOKING = {'minecraft:smelting': 'furnace', 'minecraft:blasting': 'blast_furnace', 'minecraft:smoking': 'smoker'}


# ------------------------------------------------------------------ helpers

def numbers(version):
    """'26.4.1' -> (26, 4, 1), for comparing versions."""
    return tuple(int(n) for n in re.findall(r'\d+', version))


def full(item):
    return item if ':' in item else 'minecraft:' + item


def read_properties(path):
    with open(path, encoding='utf-8') as f:
        lines = [line.strip() for line in f]
    return dict(line.split('=', 1) for line in lines if '=' in line and not line.startswith('#'))


def words(text):
    return [w for w in re.split(r'[,\s]+', text or '') if w]


def fetch(url):
    for attempt in range(4):
        try:
            request = urllib.request.Request(url, headers={'User-Agent': 'servertest'})
            with urllib.request.urlopen(request, timeout=60) as response:
                return response.read()
        except OSError as e:
            if attempt == 3 or getattr(e, 'code', None) in (403, 404):
                raise RuntimeError(f'could not download {url}: {e}') from e
            time.sleep(5 * (attempt + 1))


_locks, _locks_lock = {}, threading.Lock()


def download(url, name):
    """Downloads a file once and returns its path."""
    path = os.path.join(WORK, 'downloads', name)
    with _locks_lock:
        lock = _locks.setdefault(path, threading.Lock())
    with lock:
        if not os.path.exists(path):
            os.makedirs(os.path.dirname(path), exist_ok=True)
            data = fetch(url)
            with open(path + '.part', 'wb') as f:
                f.write(data)
            os.replace(path + '.part', path)
    return path


def newest(metadata_url, pattern):
    """The highest version in a Maven repository that matches the pattern."""
    versions = re.findall(r'<version>([^<]+)</version>', fetch(metadata_url).decode())
    versions = [v for v in versions if re.fullmatch(pattern, v)]
    if not versions:
        raise RuntimeError(f'no version like {pattern} in {metadata_url}')
    return max(versions, key=numbers)


def find_java(major):
    """The home folder of a JDK of exactly this major version."""
    homes = [os.environ.get(f'JAVA_HOME_{major}'), os.environ.get(f'JAVA_HOME_{major}_X64'), os.environ.get('JAVA_HOME')]
    homes += sorted(glob.glob('/usr/lib/jvm/*'))
    if shutil.which('java'):
        homes.append(os.path.dirname(os.path.dirname(os.path.realpath(shutil.which('java')))))
    for home in filter(None, homes):
        try:
            with open(os.path.join(home, 'release'), encoding='utf-8') as f:
                version = re.search(r'JAVA_VERSION="(\d+)', f.read())
        except OSError:
            continue
        if version and int(version[1]) == major and os.path.exists(os.path.join(home, 'bin', 'javac')):
            return home
    raise RuntimeError(f'no JDK {major} found. Install one, or set JAVA_HOME_{major} to it')


# ------------------------------------------------------- Minecraft and the mod

class Minecraft:
    """Vanilla's recipes and item tags of one version, read from Mojang's server jar."""

    def __init__(self, version):
        self.version = version
        manifest = json.loads(fetch('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json'))
        entry = next((v for v in manifest['versions'] if v['id'] == version), None)
        if not entry:
            raise RuntimeError(f'there is no Minecraft {version}')
        info = json.loads(fetch(entry['url']))
        self.java = info['javaVersion']['majorVersion']
        self.recipes, self.tags, self.blocks = {}, {}, set()
        with zipfile.ZipFile(download(info['downloads']['server']['url'], f'minecraft-{version}.jar')) as bundle:
            inner = next(n for n in bundle.namelist() if re.fullmatch(r'META-INF/versions/.+/server-.+\.jar', n))
            with zipfile.ZipFile(io.BytesIO(bundle.read(inner))) as jar:
                for name in jar.namelist():
                    if m := re.fullmatch(r'data/minecraft/recipes?/(.+)\.json', name):
                        self.recipes['minecraft:' + m[1]] = json.loads(jar.read(name))
                    elif m := re.fullmatch(r'data/minecraft/tags/items?/(.+)\.json', name):
                        self.tags['minecraft:' + m[1]] = json.loads(jar.read(name))['values']
                    elif m := re.fullmatch(r'data/minecraft/loot_tables?/blocks/(.+)\.json', name):
                        self.blocks.add('minecraft:' + m[1])


class Mod:
    """The mod's recipes and tags for one Minecraft version, straight from src/."""

    def __init__(self, minecraft, target):
        self.minecraft = minecraft
        folders = ['main'] + words(target.get('sources'))
        folders += [o for o in words(target.get('overlays')) if numbers(o) <= numbers(minecraft.version)]
        self.recipes, self.tags = {}, dict(minecraft.tags)
        for folder in folders:
            data = os.path.join(ROOT, 'src', folder, 'resources', 'data')
            for path in glob.glob(f'{data}/*/recipe/**/*.json', recursive=True):
                self.recipes[self._id(path, data, 'recipe')] = self._read(path)
            for path in glob.glob(f'{data}/*/tags/item/**/*.json', recursive=True):
                tag = self._id(path, data, 'tags/item')
                self.tags[tag] = self.tags.get(tag, []) + self._read(path)['values']

    @staticmethod
    def _read(path):
        with open(path, encoding='utf-8') as f:
            return json.load(f)

    @staticmethod
    def _id(path, data, kind):
        namespace, name = os.path.relpath(path, data).replace(os.sep, '/').split('/', 1)
        return f'{namespace}:{name[len(kind) + 1:-len(".json")]}'

    def items(self, ingredient):
        """Every item an ingredient takes, in any version's format. Loaders' own tags (#c:, #forge:) are left out."""
        if isinstance(ingredient, list):
            return list(dict.fromkeys(itertools.chain.from_iterable(self.items(i) for i in ingredient)))
        if isinstance(ingredient, dict):
            ingredient = '#' + ingredient['tag'] if 'tag' in ingredient else ingredient['item']
        if not ingredient.startswith('#'):
            return [full(ingredient)]
        found = {}
        for value in self.tags.get(full(ingredient[1:]), []):
            optional = isinstance(value, dict) and not value.get('required', True)
            value = value['id'] if isinstance(value, dict) else value
            # Optional entries are blocks that not every version has
            if value.startswith('#') or not optional or value in self.minecraft.blocks:
                found.update(dict.fromkeys(self.items(value)))
        return list(found)


def grid_of(recipe):
    """The ingredients of a crafting recipe by slot (0 to 8)."""
    if 'pattern' in recipe:
        return {y * 3 + x: recipe['key'][symbol]
                for y, row in enumerate(recipe['pattern']) for x, symbol in enumerate(row) if symbol != ' '}
    return dict(enumerate(recipe['ingredients']))


def result_of(recipe):
    result = recipe['result']
    if isinstance(result, str):
        return full(result), 1
    return full(result.get('id') or result.get('item')), result.get('count', 1)


# ------------------------------------------------------------------- clashes

def shape_of(recipe, mod):
    """A recipe as (kind, width, sets of items), without empty rows and columns. None if it's of another kind."""
    kind = recipe['type']
    if kind == 'minecraft:crafting_shaped':
        rows = [row.ljust(3) for row in recipe['pattern']]
        while not rows[0].strip():
            rows.pop(0)
        while not rows[-1].strip():
            rows.pop()
        used = [x for x in range(3) if any(row[x] != ' ' for row in rows)]
        rows = [row[used[0]:used[-1] + 1] for row in rows]
        cells = [None if c == ' ' else set(mod.items(recipe['key'][c])) for row in rows for c in row]
        return 'shaped', len(rows[0]), cells
    if kind == 'minecraft:crafting_shapeless':
        return 'shapeless', 0, [set(mod.items(i)) for i in recipe['ingredients']]
    if kind in COOKING:
        return kind, 1, [set(mod.items(recipe['ingredient']))]
    return None


def clash(a, b):
    """Whether some set of items fits both recipes."""
    def fits(x, y):
        return all((i is None) == (j is None) and (i is None or i & j) for i, j in zip(x, y))

    if a[0] == b[0] != 'shapeless':
        if a[1] != b[1] or len(a[2]) != len(b[2]):
            return False
        mirrored = [cell for i in range(0, len(a[2]), a[1]) for cell in a[2][i:i + a[1]][::-1]]
        return fits(a[2], b[2]) or (a[0] == 'shaped' and fits(mirrored, b[2]))
    if not {a[0], b[0]} <= {'shaped', 'shapeless'}:
        return False
    # At least one is shapeless: pair up the ingredients in any order
    left, right = ([cell for cell in s[2] if cell is not None] for s in (a, b))
    if len(left) != len(right):
        return False
    partner = {}

    def place(i, tried):
        for j in range(len(right)):
            if j not in tried and left[i] & right[j]:
                tried.add(j)
                if j not in partner or place(partner[j], tried):
                    partner[j] = i
                    return True
        return False

    return all(place(i, set()) for i in range(len(left)))


def find_clashes(mod):
    problems = []
    vanilla = {name: r for name, r in mod.minecraft.recipes.items() if name not in mod.recipes}
    shapes = {name: (shape_of(r, mod), r) for name, r in {**vanilla, **mod.recipes}.items() if 'result' in r}
    for name in mod.recipes:
        if name.startswith('minecraft:') and name not in mod.minecraft.recipes:
            problems.append(f'{name} is meant to replace a vanilla recipe, but vanilla has no recipe of that name')
        shape, recipe = shapes[name]
        if any(cell is not None and not cell for cell in shape[2]):
            problems.append(f'{name} has an ingredient that no item fits')
        for other, (other_shape, other_recipe) in shapes.items():
            if other == name or other_shape is None or (other in mod.recipes and other < name):
                continue
            if clash(shape, other_shape) and result_of(recipe) != result_of(other_recipe):
                problems.append(f'{name} and {other} take the same ingredients')
    return problems


# ------------------------------------------------------------------- servers

class Server:
    """A server of one loader and Minecraft version, in its own folder."""

    def __init__(self, loader, minecraft, eula):
        self.loader, self.minecraft = loader, minecraft
        self.name = f'{loader}-{minecraft.version}'
        self.folder = os.path.join(WORK, self.name)
        self.java_home = find_java(minecraft.java)
        self.java = os.path.join(self.java_home, 'bin', 'java')
        self.eula = eula
        self.lines, self.started, self.ready, self.process, self.syncs = [], threading.Event(), False, None, 0

    def install(self):
        """Installs the newest version of the loader. Returns that version."""
        mc = self.minecraft.version
        if self.loader == 'fabric':
            meta = 'https://meta.fabricmc.net/v2/versions'
            loader = json.loads(fetch(f'{meta}/loader/{mc}'))[0]['loader']['version']
            installer = json.loads(fetch(f'{meta}/installer'))[0]['version']
            api = newest('https://maven.fabricmc.net/net/fabricmc/fabric-api/fabric-api/maven-metadata.xml', r'.+\+' + re.escape(mc))
            self.fabric_api = download(f'https://maven.fabricmc.net/net/fabricmc/fabric-api/fabric-api/{api}/fabric-api-{api}.jar', f'fabric-api-{api}.jar')
            launcher = download(f'{meta}/loader/{mc}/{loader}/{installer}/server/jar', f'fabric-{mc}-{loader}-{installer}.jar')
            os.makedirs(self.folder, exist_ok=True)
            self.command = ['-jar', launcher]
            return loader
        if self.loader == 'forge':
            base, artifact = 'https://maven.minecraftforge.net/net/minecraftforge/forge', 'forge'
            version = newest(f'{base}/maven-metadata.xml', re.escape(mc) + r'-[\d.]+')
        elif mc == '1.20.1':
            base, artifact = 'https://maven.neoforged.net/releases/net/neoforged/forge', 'forge'
            version = newest(f'{base}/maven-metadata.xml', re.escape(mc) + r'-[\d.]+')
        else:
            # 1.21.1 -> 21.1.x, 26.4 -> 26.4.0.x, 26.4.1 -> 26.4.1.x
            base, artifact = 'https://maven.neoforged.net/releases/net/neoforged/neoforge', 'neoforge'
            parts = mc.split('.')[1:] if mc.startswith('1.') else mc.split('.')
            parts += ['0'] * ((2 if mc.startswith('1.') else 3) - len(parts))
            version = newest(f'{base}/maven-metadata.xml', re.escape('.'.join(parts)) + r'\.\d+(-beta)?')
        marker = os.path.join(self.folder, 'installed.txt')
        if not os.path.exists(marker) or open(marker).read() != version:
            shutil.rmtree(self.folder, ignore_errors=True)
            os.makedirs(self.folder)
            installer = download(f'{base}/{version}/{artifact}-{version}-installer.jar', f'{self.loader}-{version}-installer.jar')
            self._run(['-jar', installer, '--installServer', '.'], 'install.log')
            with open(marker, 'w') as f:
                f.write(version)
        arguments = glob.glob(f'{self.folder}/libraries/net/*/*/*/unix_args.txt')
        self.command = ['@' + os.path.relpath(arguments[0], self.folder)] if arguments else ['-jar', glob.glob(f'{self.folder}/*-shim.jar')[0]]
        return version

    def _run(self, arguments, log):
        path = os.path.join(self.folder, log)
        with open(path, 'w') as f:
            code = subprocess.run([self.java, *arguments], cwd=self.folder, stdout=f, stderr=subprocess.STDOUT, timeout=600).returncode
        if code:
            raise RuntimeError(f'java exited with {code}, see {os.path.relpath(path, ROOT)}')

    def prepare(self, jar):
        for leftover in ('world', 'mods'):
            shutil.rmtree(os.path.join(self.folder, leftover), ignore_errors=True)
        mods = os.path.join(self.folder, 'mods')
        os.makedirs(mods)
        with socket.socket() as s:
            s.bind(('127.0.0.1', 0))
            port = s.getsockname()[1]
        with open(os.path.join(self.folder, 'server.properties'), 'w') as f:
            f.write('\n'.join(['level-type=minecraft\\:flat', 'generate-structures=false', 'server-ip=127.0.0.1', f'server-port={port}',
                               'online-mode=false', 'view-distance=3', 'simulation-distance=3', 'max-tick-time=-1',
                               'pause-when-empty-seconds=0', 'sync-chunk-writes=false', '']))
        with open(os.path.join(self.folder, 'eula.txt'), 'w') as f:
            f.write(f'eula={str(self.eula).lower()}\n')
        if self.minecraft.version == '1.20.1':
            self._build_craftcheck(mods)
        if self.loader == 'fabric':
            shutil.copy(self.fabric_api, mods)
        shutil.copy(jar, mods)

    def _build_craftcheck(self, mods):
        """Compiles craftcheck/ against this server's own files."""
        source, build = os.path.join(ROOT, 'test', 'craftcheck'), os.path.join(self.folder, 'craftcheck')
        shutil.rmtree(build, ignore_errors=True)
        os.makedirs(os.path.join(build, 'classes'))
        fabric = self.loader == 'fabric'
        if fabric:
            if not glob.glob(f'{self.folder}/.fabric/remappedJars/*/*.jar'):
                self._run([*self.command, '--help'], 'install.log')  # downloads and remaps Minecraft
            with zipfile.ZipFile(self.fabric_api) as api:
                for name in api.namelist():
                    if re.search(r'fabric-(api-base|lifecycle-events-v1)-[^/]*\.jar$', name):
                        api.extract(name, build)
        with open(os.path.join(source, 'names.tsv'), encoding='utf-8') as f:
            names = [line.rstrip('\n').split('\t') for line in f if not line.startswith('#')]
        names = {mojang: fabric_name if fabric else forge_name for mojang, forge_name, fabric_name in names}
        with open(os.path.join(source, 'CraftCheck.java'), encoding='utf-8') as f:
            code = f.read()
        # Longest names first, so that whole imports are replaced before the class names in them
        pattern = '|'.join(re.escape(n) for n in sorted(names, key=len, reverse=True))
        code = re.sub(rf'(?<![\w"])({pattern})(?![\w"])', lambda m: names[m[1]], code)
        with open(os.path.join(build, 'CraftCheck.java'), 'w', encoding='utf-8') as f:
            f.write(code)
        entry = 'FabricEntry' if fabric else 'ForgeEntry'
        # Fabric's renamed Minecraft goes first, because Mojang's own jar has some of the same class names
        classpath = os.pathsep.join(glob.glob(f'{self.folder}/.fabric/remappedJars/*/*.jar')
                                    + glob.glob(f'{self.folder}/**/*.jar', recursive=True)
                                    + glob.glob(f'{build}/**/*.jar', recursive=True))
        with open(os.path.join(build, 'classpath.txt'), 'w', encoding='utf-8') as f:
            f.write(f'-cp "{classpath}"')
        done = subprocess.run([os.path.join(self.java_home, 'bin', 'javac'), '-proc:none', '-nowarn', '-d', f'{build}/classes',
                               f'@{build}/classpath.txt', f'{build}/CraftCheck.java', f'{source}/{entry}.java'],
                              capture_output=True, text=True)
        if done.returncode:
            raise RuntimeError('craftcheck does not compile:\n' + done.stderr)
        with zipfile.ZipFile(os.path.join(mods, 'craftcheck.jar'), 'w') as jar:
            for path in glob.glob(f'{build}/classes/**/*.class', recursive=True):
                jar.write(path, os.path.relpath(path, f'{build}/classes'))
            if fabric:
                jar.writestr('fabric.mod.json', json.dumps({'schemaVersion': 1, 'id': 'craftcheck', 'version': '1',
                                                            'entrypoints': {'main': ['craftcheck.FabricEntry']}}))
            else:
                jar.writestr('META-INF/mods.toml', 'modLoader="javafml"\nloaderVersion="*"\nlicense="MIT"\n'
                                                   '[[mods]]\nmodId="craftcheck"\nversion="1"\n')
                jar.writestr('pack.mcmeta', '{"pack": {"pack_format": 15, "description": "craftcheck"}}')

    def start(self):
        self.process = subprocess.Popen([self.java, '-Xmx1500m', *self.command, 'nogui'], cwd=self.folder, text=True, errors='replace',
                                        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        threading.Thread(target=self._read, daemon=True).start()
        self.started.wait(240)
        if not self.ready:
            raise RuntimeError('the server did not start:\n' + self._reasons())

    def _reasons(self):
        """The lines that say why the server stopped, or else its last ones."""
        reasons = [l for l in self.lines if re.search(r'Errors in|Caused by|Failed to (parse|load)|/(ERROR|FATAL)\]', l)]
        return ''.join('     ' + l.strip()[:300] + '\n' for l in list(dict.fromkeys(reasons))[:12] or self.lines[-15:])

    def _read(self):
        with open(os.path.join(self.folder, 'test.log'), 'w', encoding='utf-8') as log:
            for line in self.process.stdout:
                self.lines.append(line)
                log.write(line)
                log.flush()
                if re.search(r'Done \([\d.,]+s\)!', line):
                    self.ready = True
                    self.started.set()
                elif re.search(r"can't proceed with server load|Failed to start the minecraft server", line):
                    threading.Timer(3, self.started.set).start()  # some don't exit after this, so don't wait for that
        self.started.set()  # it stopped, so there's nothing left to wait for

    def send(self, *commands):
        """Runs commands and returns what the server printed meanwhile."""
        start, self.syncs = len(self.lines), self.syncs + 1
        marker = f'servertest-{self.syncs}!'
        try:
            self.process.stdin.write('\n'.join([*commands, f'say {marker}', '']))
            self.process.stdin.flush()
        except OSError:
            pass  # it stopped, which is reported below
        for _ in range(600):
            if any(marker in line for line in self.lines[start:]):
                return ''.join(self.lines[start:])
            if self.process.poll() is not None:
                break
            time.sleep(0.1)
        raise RuntimeError('the server stopped answering:\n' + self._reasons())

    def stop(self):
        if not self.process:
            return
        if not self.ready:
            self.process.kill()
        try:
            self.process.stdin.write('stop\n')
            self.process.stdin.close()
        except OSError:
            pass  # it already stopped
        try:
            self.process.wait(60)
        except subprocess.TimeoutExpired:
            self.process.kill()


# -------------------------------------------------------------------- checks

def crafting_cases(mod):
    """Grids to craft: (name, {slot: item}, expected result). Together they use every item of every tag."""
    cases, waiting, users = [], {}, {}

    def fill(recipe):
        grid = {}
        for slot, ingredient in grid_of(recipe).items():
            key = json.dumps(ingredient)
            items = mod.items(ingredient)
            queue = waiting.setdefault(key, list(items))
            grid[slot] = queue.pop(0) if queue else items[slot % len(items)]
        return grid

    for name, recipe in sorted(mod.recipes.items()):
        if recipe['type'] not in COOKING:
            cases.append((name, fill(recipe), result_of(recipe)))
            for ingredient in grid_of(recipe).values():
                users.setdefault(json.dumps(ingredient), (name, recipe))
    for key, queue in waiting.items():
        name, recipe = users[key]
        while queue:
            cases.append((f'{name}#{len(cases)}', fill(recipe), result_of(recipe)))
    # And one that must not work, to know that this check can tell the difference
    cases.append(('furnace-from-dirt', {slot: 'minecraft:dirt' for slot in range(9) if slot != 4}, None))
    return cases


def contents(output):
    """Reads the answers to /data get block ... Items: {(x, y, z): {item: count}}"""
    found = {}
    for x, y, z, data in re.findall(r'(-?\d+), (-?\d+), (-?\d+) has the following block data: (.*)', output):
        items = found.setdefault((int(x), int(y), int(z)), {})
        for stack in re.findall(r'\{([^{}]*)\}', data):
            item, count = re.search(r'id: "([^"]+)"', stack), re.search(r'[Cc]ount: (\d+)', stack)
            if item:
                items[item[1]] = items.get(item[1], 0) + (int(count[1]) if count else 1)
    return found


def check_recipes(server, mod):
    """Makes everything the mod has a recipe for. Returns the number of checks and what went wrong."""
    count = 'Count:1b' if server.minecraft.version == '1.20.1' else 'count:1'
    expected, commands, power = {}, ['forceload add 0 0 63 63'], []
    cooking = {name: r for name, r in sorted(mod.recipes.items()) if r['type'] in COOKING}
    cooking = [(f'{name} ({item})', r, item) for name, r in cooking.items() for item in mod.items(r['ingredient'])]
    for i, (name, recipe, item) in enumerate(cooking):
        x, z, ticks = i % 30 * 2, i // 30 * 2, recipe.get('cookingtime', 200)
        commands.append(f'setblock {x} 110 {z} minecraft:{COOKING[recipe["type"]]}[lit=true]{{CookTimeTotal:{ticks}s,cooking_total_time:{ticks}s,'
                        f'Items:[{{Slot:0b,id:"{item}",{count}}},{{Slot:1b,id:"minecraft:coal",{count}}}]}}')
        expected[x, 110, z] = name, result_of(recipe)
    crafting = [] if server.minecraft.version == '1.20.1' else crafting_cases(mod)
    for i, (name, grid, result) in enumerate(crafting):
        x, z = i % 20 * 3, 10 + i // 20 * 3
        items = ','.join(f'{{Slot:{slot}b,id:"{item}",count:1}}' for slot, item in grid.items())
        commands += [f'setblock {x} 109 {z} minecraft:barrel', f'setblock {x} 110 {z} minecraft:crafter[orientation=down_north]{{Items:[{items}]}}']
        power.append(f'setblock {x} 111 {z} minecraft:redstone_block')
        expected[x, 109, z] = name, result
    server.send(commands[0])
    time.sleep(2)
    server.send(*commands[1:])
    server.send(*power)
    time.sleep(max([r.get('cookingtime', 200) for _, r, _ in cooking] + [20]) / 20 + 3)
    for _ in range(6):  # a busy computer may need a little longer
        made = contents(server.send(*(f'data get block {x} {y} {z} Items' for x, y, z in expected)))
        problems = []
        for position, (name, result) in expected.items():
            got = made.get(position, {})
            if (got != {}) if result is None else (got.get(result[0]) != result[1]):
                problems.append(f'{name}: expected {result}, got {got or "nothing"}')
        if not problems:
            break
        time.sleep(5)
    return len(expected), problems


def write_grids(server, mod):
    """1.20.1: the grids for craftcheck/ to craft once the server is up."""
    cases = crafting_cases(mod)
    with open(os.path.join(server.folder, 'grids.tsv'), 'w', encoding='utf-8') as f:
        f.writelines('\t'.join([name, *(f'{slot}={item}' for slot, item in grid.items())]) + '\n' for name, grid, _ in cases)
    if os.path.exists(os.path.join(server.folder, 'crafted.tsv')):
        os.remove(os.path.join(server.folder, 'crafted.tsv'))
    return cases


def check_grids(server, cases):
    path = os.path.join(server.folder, 'crafted.tsv')
    for _ in range(100):
        if os.path.exists(path):
            break
        time.sleep(0.2)
    else:
        return len(cases), ['craftcheck gave no answer']
    with open(path, encoding='utf-8') as f:
        lines = [line.rstrip('\n').split('\t') for line in f]
    made = {name: results for name, *results in lines}
    problems = []
    for name, _, result in cases:
        # A left and a right version of a recipe both match, which is fine as long as they give the same
        want, got = set() if result is None else {f'{result[0]}={result[1]}'}, set(made.get(name, ['no answer']))
        if got != want:
            problems.append(f'{name}: expected {result}, got {", ".join(sorted(got)) or "nothing"}')
    return len(cases), problems


def log_problems(lines):
    """Lines in the server log that say something's wrong with the mod or with a recipe or tag."""
    about_mod = [l for l in lines if MOD in l and re.search(r'ERROR|WARN|error|Exception', l)]
    about_data = [l for l in lines if re.search(r"Parsing error|Couldn.t (parse|load|read).*(recipe|tag|data)|"
                                                r'Failed to (load|parse).*(recipe|tag|overlay)|Skipping (loading )?recipe', l)]
    return ['log: ' + l.strip()[:300] for l in dict.fromkeys(about_mod + about_data)]


def test(loader, minecraft, mod, jar, eula):
    """Tests one jar on one server. Returns (name, number of checks, problems)."""
    name, checks = f'{loader} {minecraft.version}', 0
    server = None
    try:
        server = Server(loader, minecraft, eula)
        name += f' ({loader} {server.install()})'
        server.prepare(jar)
        cases = write_grids(server, mod) if minecraft.version == '1.20.1' else None
        server.start()
        checks, problems = check_recipes(server, mod)
        if cases:
            more, wrong = check_grids(server, cases)
            checks, problems = checks + more, problems + wrong
        return name, checks, problems + log_problems(server.lines)
    except Exception as e:
        return name, checks, [f'{type(e).__name__}: {e}']
    finally:
        if server:
            server.stop()


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--accept-eula', action='store_true', help='you accept the Minecraft EULA (https://aka.ms/MinecraftEULA) for these servers')
    parser.add_argument('--mc', default='', help='only these Minecraft versions, separated by commas')
    parser.add_argument('--loader', default='', help='only these loaders: fabric, forge, neoforge')
    parser.add_argument('--jobs', type=int, default=3, help='how many servers run at the same time (default 3, each takes about 2 GB of memory)')
    parser.add_argument('--jars', default=os.path.join(ROOT, 'build', 'libs'), help='where the jars are (default build/libs)')
    parser.add_argument('--clashes-only', action='store_true', help="only compare the recipes with vanilla's, without starting servers")
    options = parser.parse_args()
    if not options.accept_eula and not options.clashes_only:
        parser.error('servers only start with --accept-eula. Read https://aka.ms/MinecraftEULA first.')

    version = read_properties(os.path.join(ROOT, 'gradle.properties'))['version']
    only_mc, only_loaders = words(options.mc), words(options.loader)
    failed, runs = [], []
    for path in sorted(glob.glob(os.path.join(ROOT, 'versions', '*', 'target.properties'))):
        target, name = read_properties(path), os.path.basename(os.path.dirname(path))
        jars = {}
        for loader in words(target['loaders']):
            jar = os.path.join(options.jars, f'{MOD}-{loader}-{name}-{version}.jar')
            # Other loaders that a jar is for, like NeoForge for the Forge jar of 1.20.1
            for other in [loader] + [l.lower() for l in words(target.get(f'curseforge_{loader}_loaders'))]:
                jars[other] = jar
        for mc in words(target['curseforge_game_versions']):
            if only_mc and mc not in only_mc:
                continue
            minecraft = Minecraft(mc)
            mod = Mod(minecraft, target)
            clashes = find_clashes(mod)
            print(f'{"FAIL" if clashes else "PASS"} recipes for {mc}: {len(mod.recipes)} compared with vanilla', flush=True)
            for problem in clashes:
                print('     ' + problem, flush=True)
            failed += clashes
            for loader, jar in jars.items():
                if only_loaders and loader not in only_loaders:
                    continue
                if not options.clashes_only and not os.path.exists(jar):
                    sys.exit(f'{jar} is missing. Run ./gradlew build first.')
                runs.append((loader, minecraft, mod, jar, options.accept_eula))
    if not runs:
        sys.exit('Nothing to test: no Minecraft version or loader matches.')
    if not options.clashes_only:
        with concurrent.futures.ThreadPoolExecutor(options.jobs) as pool:
            for done in concurrent.futures.as_completed([pool.submit(test, *run) for run in runs]):
                name, checks, problems = done.result()
                print(f'{"FAIL" if problems else "PASS"} {name}: {checks} checks', flush=True)
                for problem in problems[:20]:
                    print('     ' + problem, flush=True)
                if len(problems) > 20:
                    print(f'     and {len(problems) - 20} more', flush=True)
                failed += problems
    print(f'\n{len(failed)} problems' if failed else '\nEverything passed.')
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
