"""Resource observations and conservative admission, never a speed prediction."""
import ctypes
import os
from pathlib import Path
import platform
import subprocess
import statistics

MIB = 1024 * 1024


def memory_bytes():
    if os.name == 'nt':
        class Memory(ctypes.Structure):
            _fields_ = [('length', ctypes.c_ulong), ('load', ctypes.c_ulong)] + [
                (name, ctypes.c_ulonglong) for name in ('total', 'free', 'page', 'free_page', 'virtual', 'free_virtual', 'extended')]
        value = Memory()
        value.length = ctypes.sizeof(value)
        if not ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(value)):
            return None, None
        return value.total, value.free
    if Path('/proc/meminfo').exists():
        info = {line.split(':')[0]: int(line.split()[1]) * 1024 for line in Path('/proc/meminfo').read_text().splitlines()}
        return info['MemTotal'], info.get('MemAvailable')
    return None, None


def rss_bytes(pid):
    if os.name == 'nt':
        from ctypes import wintypes
        class Counters(ctypes.Structure):
            _fields_ = [('cb', wintypes.DWORD), ('faults', wintypes.DWORD)] + [
                (name, ctypes.c_size_t) for name in ('peak', 'working', 'page_peak', 'page', 'pool_peak', 'pool', 'swap', 'swap_peak')]
        kernel = ctypes.WinDLL('kernel32', use_last_error=True)
        kernel.OpenProcess.restype = wintypes.HANDLE
        kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        kernel.CloseHandle.argtypes = [wintypes.HANDLE]
        handle = kernel.OpenProcess(0x1000 | 0x0010, False, pid)
        if not handle:
            return 0
        try:
            value = Counters()
            value.cb = ctypes.sizeof(value)
            get = ctypes.WinDLL('psapi').GetProcessMemoryInfo
            get.argtypes = [wintypes.HANDLE, ctypes.c_void_p, wintypes.DWORD]
            return value.working if get(handle, ctypes.byref(value), value.cb) else 0
        finally:
            kernel.CloseHandle(handle)
    try:
        return int(Path(f'/proc/{pid}/statm').read_text().split()[1]) * os.sysconf('SC_PAGE_SIZE')
    except (OSError, ValueError):
        return 0


def snapshot():
    total, free = memory_bytes()
    logical = os.cpu_count() or 1
    usable = getattr(os, 'process_cpu_count', os.cpu_count)() or 1
    physical = None
    cpu = platform.processor()
    if os.name == 'nt':
        # Hardware inventory only, no environment/credential enumeration.
        import json
        raw = subprocess.check_output(['powershell', '-NoProfile', '-Command',
            'Get-CimInstance Win32_Processor | Select-Object Name,NumberOfCores | ConvertTo-Json -Compress'], text=True)
        rows = json.loads(raw)
        rows = rows if isinstance(rows, list) else [rows]
        physical = sum(row['NumberOfCores'] for row in rows)
        cpu = ', '.join(row['Name'].strip() for row in rows)
    # Container quota/affinity is not implied by host hardware inventory.
    return dict(cpu=cpu, physicalCores=physical, logicalCpus=logical, usableLogicalCpus=usable,
                totalMemoryBytes=total, availableMemoryBytes=free, containerLimitsQualified=False)


def capacity(resources, *, cpu_budget=4, memory_budget_mib=1024, per_worker_mib=256,
             reserve_mib=2048, threads=1):
    """Explicit budgets bound auto admission; a missing memory observation admits none."""
    if min(cpu_budget, memory_budget_mib, per_worker_mib, threads) <= 0 or reserve_mib < 0:
        raise ValueError('Invalid resource budget')
    available = resources.get('availableMemoryBytes')
    if available is None:
        return 0
    spare = max(0, available - reserve_mib * MIB)
    memory_slots = min(spare, memory_budget_mib * MIB) // (per_worker_mib * MIB)
    cpu_slots = min(resources['usableLogicalCpus'], cpu_budget) // threads
    return int(min(memory_slots, cpu_slots))


def choose_configuration(resources, calibration=None, *, cpu_budget=4, memory_budget_mib=1024,
                         reserve_mib=2048, tasks=1000000):
    """Use same-host measured speed when available, bounded by explicit admission budgets."""
    options = {}
    if calibration and calibration['resources']['cpu'] == resources['cpu']:
        for row in calibration['configurations']:
            options.setdefault((row['workers'], row['threads']), []).append(row['wallSeconds'])
    eligible = []
    for (workers, threads), timings in options.items():
        slots = capacity(resources, cpu_budget=cpu_budget, memory_budget_mib=memory_budget_mib,
                         reserve_mib=reserve_mib, threads=threads)
        if workers <= min(slots, tasks):
            eligible.append((statistics.median(timings), workers, threads))
    if eligible:
        _, workers, threads = min(eligible)
        return dict(workers=workers, threads=threads, reason='same-host measured median within budgets')
    workers = min(tasks, capacity(resources, cpu_budget=cpu_budget, memory_budget_mib=memory_budget_mib,
                                  reserve_mib=reserve_mib))
    return dict(workers=workers, threads=1, reason='conservative budget; no matching calibration')
