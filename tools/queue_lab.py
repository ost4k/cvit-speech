"""Development entry points and resource measurements for the native loopback queue."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import threading
import time
import uuid

from native_process import ROOT, capture, command, serve_queue, stop
from queue_executor import run

sys.path.insert(0, str(ROOT))
from server.resources import snapshot, capacity, rss_bytes, choose_configuration


def query(action, directory):
    return capture(f'queue-{action}', '--directory', directory)


def profile(directory, workers, threads, language, prefix):
    server, origin = serve_queue(directory)
    processes = []
    loads = []
    peak_native = peak_total = 0
    stopped = threading.Event()

    def ready(native):
        processes.append(native.process)
        loads.append(native.ready['loadMs'])

    def monitor():
        nonlocal peak_native, peak_total
        while not stopped.wait(0.05):
            worker_memory = sum(rss_bytes(p.pid) for p in list(processes) if p.poll() is None)
            peak_native = max(peak_native, worker_memory)
            peak_total = max(peak_total, worker_memory + rss_bytes(os.getpid()) + rss_bytes(server.pid))

    sampler = threading.Thread(target=monitor, daemon=True)
    sampler.start()
    started = time.perf_counter()
    try:
        with ThreadPoolExecutor(max_workers=workers) as pool:
            futures = [pool.submit(run, origin, f'{prefix}{index}', threads, ready, language)
                       for index in range(workers)]
            for future in futures:
                future.result(timeout=3600)
        elapsed = time.perf_counter() - started
    finally:
        stopped.set()
        sampler.join()
        stop(server)
    return elapsed, peak_native, peak_total, loads


def benchmark(directory, metadata, configurations, repeats):
    resources = snapshot()
    records = []
    bench_root = directory / ('runs-' + uuid.uuid4().hex[:8])
    for repeat in range(repeats):
        for workers, threads in configurations:
            current = bench_root / f'r{repeat}-w{workers}-t{threads}'
            subprocess.run(command('queue-clone', '--directory', directory, '--destination', current), check=True)
            elapsed, peak_native, peak_total, loads = profile(current, workers, threads, metadata['language'], 'native-')
            result = query('result', current)
            if result['status']['done'] != result['status']['total']:
                raise RuntimeError('Incomplete queue')
            canonical = json.dumps(result['words'], ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode()
            row = dict(workers=workers, threads=threads, repeat=repeat, wallSeconds=elapsed,
                realTimeFactor=elapsed / metadata['durationSeconds'],
                sampledPeakNativeRssBytes=peak_native, sampledPeakTotalRssBytes=peak_total,
                modelLoadMs=loads, words=len(result['words']), resultSha256=hashlib.sha256(canonical).hexdigest(),
                tasks=result['status']['total'], attempts=result['status']['attempts'],
                executors=result['executors'], inferenceSeconds=result['inferenceMs'] / 1000)
            records.append(row)
            print(json.dumps(row), flush=True)
    report = dict(input=metadata, resources=resources, autoAdmission=capacity(resources), configurations=records,
        caveats=['Wall time includes worker startup, loopback and PCM transfer; preparation is excluded.',
                 'RSS is sampled and may count shared pages more than once.',
                 'The worker and thread budget describes slots, not idle cores.',
                 'The benchmark compares execution configurations on the current host.'])
    report['recommended'] = choose_configuration(resources, report, tasks=metadata['parts'])
    return report


def write_report(path, report):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')


def automatic(args):
    status = query('status', args.directory)
    if status['total'] and status['done'] == status['total']:
        write_report(args.directory / 'result.json', query('result', args.directory))
        print(json.dumps(dict(alreadyComplete=True, status=status)))
        return
    resources = snapshot()
    calibration = json.loads(args.calibration.read_text()) if args.calibration else None
    metadata = query('input', args.directory)
    if calibration and any(calibration['input'][key] != metadata[key] for key in ('revision', 'language')):
        raise SystemExit('Calibration model/language mismatch')
    plan = choose_configuration(resources, calibration, cpu_budget=args.cpu_budget,
        memory_budget_mib=args.memory_budget_mib, reserve_mib=args.reserve_mib, tasks=status['total'] - status['done'])
    if not plan['workers']:
        raise SystemExit('No capacity within the supplied budgets; queue retained.')
    print(json.dumps(dict(plan=plan, resources=resources)), flush=True)
    elapsed, _, peak, _ = profile(args.directory, plan['workers'], plan['threads'], metadata['language'], 'auto-native-')
    result = query('result', args.directory)
    write_report(args.directory / 'result.json', result)
    report = dict(plan=plan, input=metadata, resources=resources, wallSeconds=elapsed,
        realTimeFactor=elapsed / metadata['durationSeconds'], sampledPeakTotalRssBytes=peak,
        words=len(result['words']), executors=result['executors'], status=result['status'],
        inferenceSeconds=result['inferenceMs'] / 1000)
    write_report(args.report, report)
    print(json.dumps(report), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest='command', required=True)
    prep = sub.add_parser('prepare')
    prep.add_argument('--audio', required=True)
    prep.add_argument('--directory', required=True, type=Path)
    prep.add_argument('--seconds', type=float)
    prep.add_argument('--language', choices=('uk', 'en', 'uk,en'), default='uk')
    srv = sub.add_parser('serve')
    srv.add_argument('--directory', required=True, type=Path)
    srv.add_argument('--port', type=int, default=18766)
    srv.add_argument('--lease-seconds', type=float, default=30)
    auto = sub.add_parser('run')
    auto.add_argument('--directory', required=True, type=Path)
    auto.add_argument('--calibration', type=Path)
    auto.add_argument('--cpu-budget', type=int, default=4)
    auto.add_argument('--memory-budget-mib', type=int, default=1024)
    auto.add_argument('--reserve-mib', type=int, default=2048)
    auto.add_argument('--report', type=Path, default=ROOT / '.local/reports/queue-run.json')
    bench = sub.add_parser('benchmark')
    bench.add_argument('--directory', required=True, type=Path)
    bench.add_argument('--configs', default='1x1,1x2,1x4,2x1,4x1,2x2')
    bench.add_argument('--repeats', type=int, default=1)
    bench.add_argument('--report', type=Path, default=ROOT / '.local/reports/queue-benchmark.json')
    args = parser.parse_args()
    if args.command == 'prepare':
        info = capture('queue-prepare', '--audio', args.audio, '--directory', args.directory,
                       '--seconds', args.seconds if args.seconds is not None else 'all', '--language', args.language)
        print(json.dumps(info))
    elif args.command == 'serve':
        process, origin = serve_queue(args.directory, args.port, args.lease_seconds)
        try:
            print(f'Explicit server-processing lab: {origin}', flush=True)
            return process.wait()
        except KeyboardInterrupt:
            return 0
        finally:
            stop(process)
    elif args.command == 'run':
        automatic(args)
    else:
        configs = [tuple(map(int, pair.split('x'))) for pair in args.configs.split(',')]
        if args.repeats < 1 or any(len(c) != 2 or min(c) < 1 or c[0] * c[1] > 8 for c in configs):
            raise SystemExit('Lab benchmark supports 1..8 explicit CPU slots')
        report = benchmark(args.directory, query('input', args.directory), configs, args.repeats)
        write_report(args.report, report)


if __name__ == '__main__':
    raise SystemExit(main())
