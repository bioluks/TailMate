package com.askingmeric.tailmate;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** Parses the module's {@code taildrop-incoming} stream: {@code F} lines closed by a {@code T} line per snapshot. */
final class IncomingTransfers {
    static final int NONE = 0;
    static final int SNAPSHOT = 1;
    /** An empty snapshot after a non-empty one: nothing is in flight any more. */
    static final int FINISHED = 2;

    /** One incoming file as of the latest snapshot; {@code declared} is -1 when the sender gave no size. */
    static final class Item {
        final String name;
        final long received;
        final long declared;
        final boolean done;
        final double bytesPerSecond;

        Item(String name, long received, long declared, boolean done, double bytesPerSecond) {
            this.name = name; this.received = received; this.declared = declared;
            this.done = done; this.bytesPerSecond = bytesPerSecond;
        }
    }

    private static final long MIN_RATE_INTERVAL = 500;
    /** name → {bytes, millis} of the last rate sample. */
    private final Map<String, long[]> samples = new HashMap<>();
    private final Map<String, Double> rates = new HashMap<>();
    private ArrayList<Item> pending = new ArrayList<>();
    private List<Item> items = Collections.emptyList();
    private boolean seenFiles;

    /** Same rules as the module's receipt broadcast: a plain basename. */
    static boolean validName(String name) {
        return name != null && !name.isEmpty() && name.length() <= 255 && !name.equals(".") && !name.equals("..")
                && name.indexOf('/') < 0 && name.indexOf('\\') < 0 && !name.matches("(?s).*[\\p{Cntrl}].*");
    }

    /** Feeds one stream line read at monotonic {@code nowMillis}; malformed lines are ignored. */
    int feed(String line, long nowMillis) {
        if (line.equals("T")) {
            List<Item> next = Collections.unmodifiableList(pending);
            pending = new ArrayList<>();
            items = next;
            Set<String> present = new HashSet<>();
            for (Item item : next) present.add(item.name);
            samples.keySet().retainAll(present);
            rates.keySet().retainAll(present);
            if (next.isEmpty()) return seenFiles ? FINISHED : SNAPSHOT;
            seenFiles = true;
            return SNAPSHOT;
        }
        if (!line.startsWith("F\t")) return NONE;
        String[] fields = line.split("\t", 5);
        if (fields.length != 5 || !validName(fields[4])) return NONE;
        boolean done = "1".equals(fields[3]);
        if (!done && !"0".equals(fields[3])) return NONE;
        long received, declared;
        try {
            received = Long.parseLong(fields[1]);
            declared = Long.parseLong(fields[2]);
        } catch (NumberFormatException e) { return NONE; }
        if (received < 0 || declared < -1) return NONE;
        pending.add(new Item(fields[4], received, declared, done, rate(fields[4], received, nowMillis)));
        return NONE;
    }

    private double rate(String name, long received, long now) {
        long[] last = samples.get(name);
        if (last == null || received < last[0]) {
            samples.put(name, new long[]{received, now});
            rates.put(name, 0.0);
            return 0;
        }
        long elapsed = now - last[1];
        if (elapsed < MIN_RATE_INTERVAL) {
            Double previous = rates.get(name);
            return previous == null ? 0 : previous;
        }
        double value = (received - last[0]) * 1000.0 / elapsed;
        last[0] = received;
        last[1] = now;
        rates.put(name, value);
        return value;
    }

    /** The latest complete snapshot (immutable). */
    List<Item> items() { return items; }

    static List<String> inFlight(List<Item> items) {
        List<String> names = new ArrayList<>();
        for (Item item : items) if (!item.done && !names.contains(item.name)) names.add(item.name);
        return names;
    }

    static long received(List<Item> items) {
        long total = 0;
        for (Item item : items) total += item.received;
        return total;
    }

    /** Sum of declared sizes, or -1 when any file has no declared size. */
    static long declared(List<Item> items) {
        long total = 0;
        for (Item item : items) {
            if (item.declared < 0) return -1;
            total += item.declared;
        }
        return total;
    }

    static double bytesPerSecond(List<Item> items) {
        double total = 0;
        for (Item item : items) total += item.bytesPerSecond;
        return total;
    }

    /** 0-100, or -1 when the total is unknown. */
    static int percent(long received, long declared) {
        if (declared < 0) return -1;
        if (declared == 0) return 100;
        return (int) Math.min(100, received * 100.0 / declared);
    }
}
