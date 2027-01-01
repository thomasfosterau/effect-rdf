"""python stores.py <store> <directory of data.ttl and queries> <directory for the database>"""

import multiprocessing
import statistics
import sys
import time
from pathlib import Path

BUDGET = 1.0
LIMIT = 30
store, source, database = sys.argv[1], Path(sys.argv[2]), Path(sys.argv[3])


def measure(name, run):
    times = []
    count = 0
    began = time.perf_counter()
    while len(times) < 15 or time.perf_counter() - began < BUDGET:
        start = time.perf_counter()
        count = run()
        times.append((time.perf_counter() - start) * 1000)
        if len(times) >= 3 and time.perf_counter() - began > 4 * BUDGET:
            break
    warm = times[min(5, len(times) // 3) :]
    print(f"{name}\t{statistics.median(warm)}\t{count}", flush=True)


start = time.perf_counter()
if store == "oxigraph":
    import pyoxigraph

    opened = pyoxigraph.Store(str(database))
    with (source / "data.ttl").open("rb") as data:
        opened.load(data, format=pyoxigraph.RdfFormat.TURTLE)
    select = opened.query
else:
    import rdflib
    from rdflib import plugin
    from rdflib.store import Store
    from rdflib_sqlalchemy import registerplugins

    registerplugins()
    identifier = rdflib.URIRef("http://example.org/graph")
    graph = rdflib.Graph(plugin.get("SQLAlchemy", Store)(identifier=identifier), identifier)
    graph.open(rdflib.Literal(f"sqlite:///{database}/rdflib.db"), create=True)
    parsed = rdflib.Graph().parse(source / "data.ttl")
    graph.addN((subject, predicate, value, graph) for subject, predicate, value in parsed)
    graph.commit()
    select = graph.query
print(f"load\t{(time.perf_counter() - start) * 1000}\t0", flush=True)
for file in sorted((source / "queries").iterdir()):
    query = file.read_text()
    # In a process of its own: a statement that SQLite is running cannot be interrupted from here
    child = multiprocessing.get_context("fork").Process(
        target=measure, args=(file.stem, lambda: sum(1 for _ in select(query)))
    )
    child.start()
    child.join(LIMIT)
    if child.is_alive():
        child.kill()
        print(f"{file.stem}\tinf\t0", flush=True)
    elif child.exitcode != 0:
        print(f"{file.stem}\tnan\t0", flush=True)
