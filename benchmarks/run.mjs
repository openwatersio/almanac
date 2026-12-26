#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { arch, cpus, hostname, platform, release, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { benchmarkPorts, compare, validate } from './compare.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const bench = join(root, 'benchmarks');
const { values } = parseArgs({ options: {
    base: { type: 'string', default: 'HEAD' },
    port: { type: 'string', default: 'both' },
    output: { type: 'string' },
    threshold: { type: 'string', default: '20' },
    skip: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
} });
if (values.help) {
    console.log('Usage: node benchmarks/run.mjs [--base git-ref] [--port typescript|swift|kotlin|both|all] [--output directory] [--threshold percent] [--skip name-regex]');
    process.exit(0);
}
const ports = new Map(benchmarkPorts.map((port) => [port, [port]]));
ports.set('both', ['typescript', 'swift']);
ports.set('all', benchmarkPorts);
assert.ok(ports.has(values.port), 'Unknown port');
const threshold = Number(values.threshold);
assert.ok(values.threshold.trim() && Number.isFinite(threshold) && threshold >= 0, 'Invalid threshold percentage');
const suite = JSON.parse(readFileSync(join(bench, 'cases.json')));
assert.ok(Number.isFinite(suite.sampleMs) && suite.sampleMs > 0 && Number.isFinite(suite.warmupMs) && suite.warmupMs >= 0
    && Number.isSafeInteger(suite.samples) && suite.samples >= 7,
    'Invalid sampling settings');
for (const spec of suite.cases) {
    assert.ok(Number.isFinite(Date.parse(spec.from)) && Number.isFinite(Date.parse(spec.to ?? spec.from)), 'Invalid workload dates');
    assert.ok(Number.isSafeInteger(spec.count ?? 1) && (spec.count ?? 1) > 0, 'Invalid workload count');
}
// A base without an API has nothing to compare; runners still index the full list.
const skip = values.skip === undefined ? null : new RegExp(values.skip);
const selected = suite.cases.map((spec, index) => ({ spec, index })).filter(({ spec }) => !skip?.test(spec.name));
assert.ok(selected.length > 0, 'Every workload was skipped');

const capture = (command, args, options = {}) => execFileSync(command, args,
    { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], ...options }).trim();
const build = (command, args, options = {}) => execFileSync(command, args,
    { cwd: root, stdio: 'inherit', ...options });
const git = (...args) => capture('git', args);
const baseRevision = git('rev-parse', '--verify', '--end-of-options', values.base + '^{commit}');
const revision = git('rev-parse', 'HEAD');
const dirty = git('status', '--porcelain').length > 0;
const output = resolve(values.output ?? join(root, '.benchmarks', new Date().toISOString().replaceAll(':', '-')));
mkdirSync(output, { recursive: true });
const temp = mkdtempSync(join(tmpdir(), 'almanac-bench-'));
const baseline = join(temp, 'source');
const hash = createHash('sha256');
const kotlinHarness = ['build.gradle.kts', 'settings.gradle.kts', 'src/main/kotlin/Benchmark.kt'];
for (const path of ['cases.json', 'typescript.mjs', 'swift/main.swift', 'Package.swift', 'run.mjs', 'compare.mjs',
    ...kotlinHarness.map((path) => 'kotlin/' + path)]) {
    hash.update(path).update(readFileSync(join(bench, path)));
}
const harness = hash.digest('hex');
const machine = { platform: platform(), arch: arch(), os: release(), cpu: cpus()[0].model, cores: cpus().length, host: hostname() };
const summary = [
    '# Almanac performance', '',
    'Base: ' + baseRevision + '; candidate: ' + revision + (dirty ? ' (working tree)' : '') + '.',
    '',
    'Same runner and harness, ' + suite.warmupMs + ' ms warmup per process, ' + suite.samples + ' interleaved process pairs using batches calibrated to '
        + suite.sampleMs + ' ms per workload. Build/startup time excluded.', '',
];
if (selected.length < suite.cases.length) {
    summary.push('Skipped workloads matching /' + values.skip + '/: '
        + suite.cases.filter((spec) => skip.test(spec.name)).map((spec) => spec.name).join(', ') + '.', '');
}
let regressed = false;
try {
    // Export code without checking out or modifying the developer's working tree.
    mkdirSync(baseline);
    build('git', ['archive', '--format=tar', '--output=' + join(temp, 'base.tar'), baseRevision]);
    build('tar', ['-xf', join(temp, 'base.tar'), '-C', baseline]);
    for (const port of ports.get(values.port)) {
        const compiler = join(root, 'typescript/node_modules/typescript/bin/tsc');
        const java = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, 'bin/java') : 'java';
        const runtime = port === 'typescript'
            ? process.version + '; TypeScript ' + capture(process.execPath, [compiler, '--version'])
            : port === 'kotlin' ? capture(java, ['--version']) : capture('swift', ['--version']);
        if (port === 'kotlin') {
            assert.match(runtime, /^(?:openjdk|java) 17(?:[.\s+-]|$)/, 'Kotlin benchmarks require JDK 17');
        }
        const commands = {};
        // Build BOTH revisions before timing either one.
        for (const [label, source] of [['base', baseline], ['candidate', root]]) {
            console.error('Building ' + port + ' ' + label + '...');
            if (port === 'typescript') {
                build(process.execPath, [compiler, '-p', join(source, 'typescript/tsconfig.json')]);
                commands[label] = [process.execPath, [join(bench, 'typescript.mjs'), join(source, 'typescript/dist/index.js')]];
            } else if (port === 'kotlin') {
                assert.ok(existsSync(join(source, 'kotlin/src/main/kotlin')),
                    'Kotlin benchmarking requires a base with the Kotlin/JVM port');
                // The Kotlin harness is compiled once for both revisions, so it cannot detect this itself.
                assert.ok(!selected.some(({ spec }) => spec.operation === 'earthApsides')
                    || existsSync(join(source, 'kotlin/src/main/kotlin/io/openwaters/almanac/EarthRadius.kt')),
                    "Earth apsides read the complete radius series since EarthRadius.kt; pass --skip '^earth/' for older bases");
                const project = join(temp, label + '-kotlin');
                for (const path of kotlinHarness) {
                    cpSync(join(bench, 'kotlin', path), join(project, path));
                }
                build(join(root, 'kotlin/gradlew'), ['--no-daemon', '--project-dir', project, 'installDist',
                    '-Pkotlin.compiler.execution.strategy=in-process', '-PalmanacSource=' + source]);
                commands[label] = [join(project, 'build/install/almanac-benchmarks/bin/almanac-benchmarks'), [join(bench, 'cases.json')]];
            } else {
                const env = { ...process.env, ALMANAC_SOURCE: source };
                const args = ['build', '-c', 'release', '--package-path', bench, '--scratch-path', join(temp, label + '-swift')];
                build('swift', [...args, '--product', 'AlmanacBenchmarks'], { env });
                const bin = capture('swift', [...args, '--show-bin-path'], { env });
                commands[label] = [join(bin, 'AlmanacBenchmarks'), [join(bench, 'cases.json')]];
            }
        }
        const reports = Object.fromEntries(['base', 'candidate'].map((label) => [label, {
                port, harness, environment: { ...machine, runtime },
                revision: label === 'base' ? baseRevision : revision,
                dirty: label === 'candidate' && dirty,
                recordedAt: new Date().toISOString(), settings: suite,
                results: [],
        }]));
        // Keep paired measurements close and alternate which revision runs first.
        // A whole-suite base-then-candidate run drifted 42% on unchanged CI code.
        for (const [position, { spec, index }] of selected.entries()) {
            console.error('Measuring ' + port + ' ' + spec.name + '...');
            for (let round = 0; round < suite.samples; round++) {
                const order = round % 2 === 0 ? ['base', 'candidate'] : ['candidate', 'base'];
                for (const label of order) {
                    const [command, args] = commands[label];
                    const previous = reports[label].results[position];
                    const fixedIterations = previous ? [String(previous.iterations)] : [];
                    const sample = JSON.parse(capture(command, [...args, String(index), ...fixedIterations]));
                    assert.equal(sample.name, spec.name, 'Runner skipped workload');
                    assert.equal(sample.samplesMs.length, 1, 'Runner must emit one sample per process');
                    if (previous) {
                        assert.equal(sample.iterations, previous.iterations, 'Batch size changed');
                        assert.ok(Math.abs(sample.checksum - previous.checksum) <= Math.max(1, Math.abs(previous.checksum)) * 1e-9,
                            'Output changed between processes: ' + spec.name);
                        previous.samplesMs.push(sample.samplesMs[0]);
                    } else {
                        reports[label].results.push(sample);
                    }
                }
            }
        }
        for (const [label, report] of Object.entries(reports)) {
            validate(report);
            writeFileSync(join(output, label + '-' + port + '.json'), JSON.stringify(report, null, 2) + '\n');
        }
        const result = compare(reports.base, reports.candidate, threshold);
        regressed ||= result.regressed;
        summary.push(result.markdown);
        console.log(result.markdown);
    }
    process.exitCode = regressed ? 1 : 0;
} catch (error) {
    summary.push('Benchmark failed: ' + error.message);
    console.error(error.message);
    process.exitCode = 1;
} finally {
    writeFileSync(join(output, 'summary.md'), summary.join('\n') + '\n');
    console.error('Results: ' + output);
    rmSync(temp, { recursive: true, force: true });
}
