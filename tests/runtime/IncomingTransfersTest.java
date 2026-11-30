package com.askingmeric.tailmate;

import java.util.Arrays;
import java.util.List;

public final class IncomingTransfersTest {
    private static void equal(Object expected, Object actual) {
        if (!expected.equals(actual)) throw new AssertionError("Expected " + expected + ", got " + actual);
    }

    public static void main(String[] args) {
        IncomingTransfers parser = new IncomingTransfers();
        // An empty snapshot before any file is not the end of the stream.
        equal(IncomingTransfers.SNAPSHOT, parser.feed("T", 0));
        equal(0, parser.items().size());

        equal(IncomingTransfers.NONE, parser.feed("F\t1000\t4000\t0\tmovie part.mkv", 1000));
        equal(IncomingTransfers.NONE, parser.feed("F\t10\t-1\t1\tnotes.txt", 1000));
        // Malformed lines never become items: traversal, bad numbers, bad flags, missing fields.
        equal(IncomingTransfers.NONE, parser.feed("F\t1\t2\t0\t../etc", 1000));
        equal(IncomingTransfers.NONE, parser.feed("F\t1\t2\t0\ta/b", 1000));
        equal(IncomingTransfers.NONE, parser.feed("F\tx\t2\t0\tbad", 1000));
        equal(IncomingTransfers.NONE, parser.feed("F\t1\t-2\t0\tbad", 1000));
        equal(IncomingTransfers.NONE, parser.feed("F\t1\t2\t2\tbad", 1000));
        equal(IncomingTransfers.NONE, parser.feed("F\t1\t2\t0", 1000));
        equal(IncomingTransfers.NONE, parser.feed("garbage", 1000));
        equal(0, parser.items().size());
        equal(IncomingTransfers.SNAPSHOT, parser.feed("T", 1000));
        List<IncomingTransfers.Item> items = parser.items();
        equal(2, items.size());
        equal("movie part.mkv", items.get(0).name);
        equal(Arrays.asList("movie part.mkv"), IncomingTransfers.inFlight(items));
        equal(1010L, IncomingTransfers.received(items));
        equal(-1L, IncomingTransfers.declared(items));
        equal(-1, IncomingTransfers.percent(1010, -1));

        parser.feed("F\t3000\t4000\t0\tmovie part.mkv", 2000);
        parser.feed("T", 2000);
        items = parser.items();
        equal(1, items.size());
        equal(2000.0, items.get(0).bytesPerSecond);
        equal(75, IncomingTransfers.percent(IncomingTransfers.received(items), IncomingTransfers.declared(items)));
        // Too-close samples keep the previous rate instead of spiking.
        parser.feed("F\t3500\t4000\t0\tmovie part.mkv", 2100);
        parser.feed("T", 2100);
        equal(2000.0, parser.items().get(0).bytesPerSecond);
        equal(100, IncomingTransfers.percent(0, 0));
        equal(100, IncomingTransfers.percent(5000, 4000));

        equal(IncomingTransfers.FINISHED, parser.feed("T", 3000));
        equal(0, parser.items().size());

        if (IncomingTransfers.validName("..") || IncomingTransfers.validName("a\nb") || IncomingTransfers.validName(""))
            throw new AssertionError("Invalid names must be rejected");
    }
}
