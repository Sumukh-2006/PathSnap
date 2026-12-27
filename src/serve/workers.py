"""Worker processes.

Streaming decoders keep state between fixes, so each (session, model)
lives in one fixed worker process and every fix for it goes there in
order: N processes, one Pipe each (a process pool cannot pin a task to a
process). Batch matches for `at_finish` models are stateless and go to a
separate process pool, so a slow one cannot hold up anyone's fixes.
"""

import multiprocessing as mp
import threading
from concurrent.futures import Future, ProcessPoolExecutor
from concurrent.futures.process import BrokenProcessPool
from pathlib import Path

from serve import models

# OWN CHOICE: a streaming call normally takes milliseconds. A process silent
# for this long is stuck: it is stopped, and a new one takes its place.
CALL_SECONDS: float = 120.0


def serve_forever(connection, results: str) -> None:
    """A streaming worker: (command, key, *arguments) in, (ok, value) out."""
    decoders: dict[str, object] = {}
    while True:
        try:
            command, key, *arguments = connection.recv()
        except (EOFError, OSError):  # the server process has gone
            return
        try:
            if command == "warm":
                models.warm_up_online(results)
                value = None
            elif command == "open":
                model, map_dir = arguments
                decoders[key] = (models.open_online(model, map_dir, results),
                                 map_dir)
                value = None
            elif command == "push":
                (fixes,) = arguments
                decoder, map_dir = decoders[key]
                update = decoder.push(fixes)
                g = models.graph(map_dir)
                value = {"kept": update.kept,
                         "committed": update.committed,
                         "tentative": update.tentative,
                         "pending_fixes": update.pending_fixes,
                         "break": update.new_trip,
                         "geometry": {
                             "committed": models.geometry(g, update.committed),
                             "tentative": models.geometry(g, update.tentative)}}
            elif command == "finish":
                (truth,) = arguments
                decoder, map_dir = decoders.pop(key)
                route, counts = decoder.finish()
                value = models.result(models.graph(map_dir), route, counts, truth)
            elif command == "close":
                decoders.pop(key, None)
                value = None
            else:
                raise ValueError(f"unknown command {command!r}")
            connection.send((True, value))
        except Exception as error:  # reported to the session, worker lives on
            connection.send((False, f"{type(error).__name__}: {error}"))


class Worker:
    def __init__(self, context, results: Path) -> None:
        self.connection, child = context.Pipe()
        self.process = context.Process(target=serve_forever,
                                       args=(child, str(results)), daemon=True)
        self.process.start()
        child.close()    # so that `recv` ends when the process does
        self.lock = threading.Lock()
        self.keys: set[str] = set()
        self.maps: set[str] = set()
        self.warmed = threading.Event()
        threading.Thread(target=self.warm, daemon=True).start()

    def warm(self) -> None:
        try:
            self.call("warm", "")
        except RuntimeError:
            pass    # the model reports itself unavailable, or the process died
        self.warmed.set()

    def call(self, command: str, key: str, *arguments):
        with self.lock:
            try:
                self.connection.send((command, key, *arguments))
                if not self.connection.poll(CALL_SECONDS):
                    self.process.kill()
                    raise RuntimeError("the matching process stopped responding")
                ok, value = self.connection.recv()
            except (EOFError, OSError):
                raise RuntimeError("the matching process has stopped") from None
        if not ok:
            raise RuntimeError(value)
        return value


class Workers:
    """A process that dies takes only its own sessions with it: the next
    session gets a new one."""

    def __init__(self, results: Path, streaming: int, batch: int) -> None:
        self.context = mp.get_context("spawn")  # never fork a process holding CUDA
        self.results: Path = results
        self.batch_size: int = batch
        self.lock = threading.Lock()
        self.placed: dict[str, Worker] = {}
        self.streaming: list[Worker] = [Worker(self.context, results)
                                        for _ in range(streaming)]
        self.start_batch()

    def start_batch(self) -> None:
        """A new pool, with one warm-up per process so that imports and Numba
        compilation are done before the first real match. The pool starts a
        process per waiting task, so `batch_size` tasks reach them all."""
        self.batch = ProcessPoolExecutor(self.batch_size, mp_context=self.context)
        self.warming: list[Future] = [self.batch.submit(models.warm_up_batch)
                                      for _ in range(self.batch_size)]

    def submit(self, function, *arguments) -> Future:
        """Run in the batch pool. One dead process breaks a whole pool, so a
        broken one is replaced."""
        with self.lock:
            try:
                return self.batch.submit(function, *arguments)
            except BrokenProcessPool:
                self.start_batch()
                return self.batch.submit(function, *arguments)

    def revive(self) -> None:
        """Replace streaming processes that have died (call with the lock)."""
        for index, worker in enumerate(self.streaming):
            if not worker.process.is_alive():
                self.streaming[index] = Worker(self.context, self.results)

    def place(self, key: str, map_id: str) -> Worker:
        """A worker that already has the map parsed, else the least busy."""
        with self.lock:
            self.revive()
            warm = [w for w in self.streaming if map_id in w.maps]
            worker = min(warm or self.streaming, key=lambda w: len(w.keys))
            worker.keys.add(key)
            worker.maps.add(map_id)
            self.placed[key] = worker
            return worker

    def release(self, key: str) -> None:
        with self.lock:
            worker = self.placed.pop(key, None)
            if worker is not None:
                worker.keys.discard(key)

    def ready(self) -> bool:
        """Every process is running and has finished its warm-up match."""
        with self.lock:
            self.revive()
            return (all(w.warmed.is_set() for w in self.streaming)
                    and all(f.done() for f in self.warming))
