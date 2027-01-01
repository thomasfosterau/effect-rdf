// java -cp 'lib/*' Stores.java <store> <directory of data.ttl and queries> <directory for the database>
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.function.ToLongFunction;
import org.apache.jena.query.Dataset;
import org.apache.jena.query.QueryExecutionFactory;
import org.apache.jena.query.ReadWrite;
import org.apache.jena.riot.RDFDataMgr;
import org.apache.jena.tdb2.TDB2Factory;
import org.eclipse.rdf4j.repository.RepositoryConnection;
import org.eclipse.rdf4j.repository.sail.SailRepository;
import org.eclipse.rdf4j.rio.RDFFormat;
import org.eclipse.rdf4j.sail.nativerdf.NativeStore;

public class Stores {
  static final long BUDGET = 1_000_000_000L;

  static void measure(Map<String, String> queries, ToLongFunction<String> run) {
    queries.forEach((name, query) -> {
      List<Double> times = new ArrayList<>();
      long count = 0;
      long began = System.nanoTime();
      while (times.size() < 15 || System.nanoTime() - began < BUDGET) {
        long start = System.nanoTime();
        count = run.applyAsLong(query);
        times.add((System.nanoTime() - start) / 1e6);
        if (times.size() >= 3 && System.nanoTime() - began > 4 * BUDGET) break;
      }
      List<Double> warm = new ArrayList<>(times.subList(Math.min(5, times.size() / 3), times.size()));
      Collections.sort(warm);
      System.out.println(name + "\t" + warm.get(warm.size() / 2) + "\t" + count);
    });
  }

  public static void main(String[] args) throws IOException {
    Path input = Path.of(args[1]);
    Map<String, String> queries = new TreeMap<>();
    try (var files = Files.list(input.resolve("queries"))) {
      for (Path file : files.toList()) {
        queries.put(file.getFileName().toString().replace(".rq", ""), Files.readString(file));
      }
    }
    Path data = input.resolve("data.ttl");
    long start = System.nanoTime();
    if (args[0].equals("jena")) {
      Dataset dataset = TDB2Factory.connectDataset(args[2]);
      dataset.begin(ReadWrite.WRITE);
      RDFDataMgr.read(dataset.getDefaultModel(), data.toUri().toString());
      dataset.commit();
      dataset.end();
      System.out.println("load\t" + (System.nanoTime() - start) / 1e6 + "\t0");
      dataset.begin(ReadWrite.READ);
      measure(queries, query -> {
        try (var execution = QueryExecutionFactory.create(query, dataset)) {
          var results = execution.execSelect();
          long count = 0;
          while (results.hasNext()) {
            var row = results.next();
            results.getResultVars().forEach(row::get);
            count++;
          }
          return count;
        }
      });
      dataset.end();
    } else {
      var repository = new SailRepository(new NativeStore(Path.of(args[2]).toFile(), "spoc,posc,ospc"));
      try (RepositoryConnection connection = repository.getConnection()) {
        connection.begin();
        connection.add(data.toFile(), RDFFormat.TURTLE);
        connection.commit();
        System.out.println("load\t" + (System.nanoTime() - start) / 1e6 + "\t0");
        measure(queries, query -> {
          try (var results = connection.prepareTupleQuery(query).evaluate()) {
            long count = 0;
            while (results.hasNext()) {
              // Values are read from the disk only when asked for
              for (var binding : results.next()) binding.getValue().stringValue();
              count++;
            }
            return count;
          }
        });
      }
      repository.shutDown();
    }
  }
}
