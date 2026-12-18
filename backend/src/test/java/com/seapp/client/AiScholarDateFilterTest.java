package com.seapp.client;

import static org.assertj.core.api.Assertions.assertThat;
import java.net.InetSocketAddress;
import java.time.LocalDate;
import java.util.concurrent.atomic.AtomicReference;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.Test;

class AiScholarDateFilterTest {
    @Test void passesDateAndNewestOrderThroughToPython() throws Exception {
        var query=new AtomicReference<String>();
        var server=HttpServer.create(new InetSocketAddress("127.0.0.1",0),0);
        server.createContext("/api/v1/papers/search",exchange->{
            query.set(exchange.getRequestURI().getQuery());
            var bytes="{\"papers\":[],\"attempts\":[],\"failed\":false}".getBytes();
            exchange.getResponseHeaders().set("Content-Type","application/json");
            exchange.sendResponseHeaders(200,bytes.length);
            exchange.getResponseBody().write(bytes); exchange.close();
        });
        server.start();
        try {
            var client=new AiScholarClient("http://127.0.0.1:"+server.getAddress().getPort(),5, "");
            client.search("openalex","AI tutoring",10,1,LocalDate.of(2024,11,15),true);
            assertThat(query.get()).contains("from_publication_date=2024-11-15","newest=true","per_page=10","include_attempts=true");
            client.search("openalex", "AI tutoring", 5, 1, LocalDate.of(2024, 11, 15), false, true, 20);
            assertThat(query.get()).contains("from_publication_date=2024-11-15", "most_cited=true", "min_citations=20", "per_page=5")
                    .doesNotContain("newest=");
        } finally {server.stop(0);}
    }
}
