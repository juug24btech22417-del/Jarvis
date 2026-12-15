package com.starkindustries.jarvis;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.SystemClock;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.*;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/** Resolve only the laptop holding the existing pairing. Never send the
 * bearer to an unverified address, including the last IP on a new Wi-Fi. */
final class LaptopDiscovery {
    private static final SecureRandom random = new SecureRandom();
    private static String cached, previous;
    private static byte[] pairing;
    private static Network network, lastWifi;
    private static long until;

    private final Mac mac;
    private final String nonce, query;
    private final int port;
    private String vpn;

    private static String hex(byte[] bytes) {
        StringBuilder out = new StringBuilder();
        for (byte b : bytes) out.append(Integer.toHexString((b & 255) + 256).substring(1));
        return out.toString();
    }

    private LaptopDiscovery(String token, int port) throws Exception {
        this.port = port;
        mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(token.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
        byte[] bytes = new byte[16];
        random.nextBytes(bytes);
        nonce = hex(bytes);
        query = "JARVIS1:" + nonce + ":" + sign("find:" + nonce);
    }

    private String sign(String s) {
        return hex(mac.doFinal(s.getBytes(StandardCharsets.UTF_8)));
    }

    private boolean valid(String ip, byte[] proof) {
        String answer = sign("found:" + nonce + ":" + ip + ":" + port);
        return MessageDigest.isEqual(answer.getBytes(StandardCharsets.US_ASCII), proof);
    }

    private boolean verify(URL url) {
        HttpURLConnection h = null;
        try {
            h = (HttpURLConnection)new URL(url, "/api/discovery").openConnection(Proxy.NO_PROXY);
            h.setInstanceFollowRedirects(false);
            h.setUseCaches(false);
            h.setConnectTimeout(url.getHost().startsWith("100.") ? 3500 : 900);
            h.setReadTimeout(3000);
            h.setRequestProperty("X-Jarvis-Discovery", query);
            if (h.getResponseCode() != 200) return false;
            byte[] proof = new byte[64];
            try (DataInputStream in = new DataInputStream(h.getInputStream())) {
                in.readFully(proof);
            }
            if (!valid(url.getHost(), proof)) return false;
            String hint = h.getHeaderField("X-Jarvis-VPN");
            if (hint != null) {
                String[] fields = hint.split("/");
                if (fields.length == 2 && fields[0].matches("100\\.(6[4-9]|[7-9]\\d|1[01]\\d|12[0-7])\\.\\d{1,3}\\.\\d{1,3}")
                    && valid(fields[0], fields[1].getBytes(StandardCharsets.US_ASCII)))
                    vpn = "http://" + fields[0] + ":" + port;
            }
            return true;
        } catch (IOException e) { return false; }
        finally { if (h != null) h.disconnect(); }
    }

    private String find(Network wifi, ConnectivityManager cm) throws IOException {
        byte[] request = query.getBytes(StandardCharsets.US_ASCII);
        try (DatagramSocket socket = new DatagramSocket()) {
            wifi.bindSocket(socket);
            socket.setBroadcast(true);
            android.net.LinkProperties props = cm.getLinkProperties(wifi);
            if (props == null || props.getInterfaceName() == null) return null;
            NetworkInterface nic = NetworkInterface.getByName(props.getInterfaceName());
            if (nic == null) return null;
            Set<InetAddress> targets = new HashSet<>();
            targets.add(InetAddress.getByName("255.255.255.255"));
            for (InterfaceAddress addr : nic.getInterfaceAddresses())
                if (addr.getBroadcast() != null) targets.add(addr.getBroadcast());
            for (int round = 0; round < 2; round++) {
                for (InetAddress target : targets) {
                    try { socket.send(new DatagramPacket(request, request.length, target, port)); }
                    catch (IOException ignored) {}
                }
                long end = SystemClock.elapsedRealtime() + 550;
                while (SystemClock.elapsedRealtime() < end) {
                    socket.setSoTimeout((int)Math.max(1, end - SystemClock.elapsedRealtime()));
                    DatagramPacket reply = new DatagramPacket(new byte[65], 65);
                    try { socket.receive(reply); }
                    catch (SocketTimeoutException timeout) { break; }
                    String ip = reply.getAddress().getHostAddress();
                    if (reply.getPort() == port && reply.getLength() == 64 &&
                        valid(ip, Arrays.copyOf(reply.getData(), 64))) return "http://" + ip + ":" + port;
                }
            }
        }
        return null;
    }

    static synchronized String resolve(Context context, String base, String token, boolean force) throws Exception {
        if (token == null || token.isEmpty()) throw new IOException();
        ConnectivityManager cm = context.getSystemService(ConnectivityManager.class);
        Network active = cm.getActiveNetwork();
        if (active == null) throw new IOException();
        byte[] id = MessageDigest.getInstance("SHA-256").digest(token.getBytes(StandardCharsets.UTF_8));
        Network wifi = null;
        boolean tunneled = false;
        for (Network n : cm.getAllNetworks()) {
            NetworkCapabilities caps = cm.getNetworkCapabilities(n);
            if (caps == null) continue;
            if (caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) tunneled = true;
            else if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) wifi = n;
        }
        // The default VPN handle may stay unchanged when its Wi-Fi drops.
        boolean same = active.equals(network) && Objects.equals(lastWifi,wifi) && Arrays.equals(id, pairing);
        if (!force && same && (base.equals(previous) || base.equals(cached)) && SystemClock.elapsedRealtime() < until) {
            if (cached == null) throw new IOException();
            return cached;
        }
        URL url = new URL(base);
        int port = url.getPort() > 0 ? url.getPort() : url.getDefaultPort();
        LaptopDiscovery probe = new LaptopDiscovery(token, port);
        android.content.SharedPreferences prefs = context.getSharedPreferences("laptop-routes", 0);
        String tag = hex(id);
        boolean isVpn = url.getHost().startsWith("100.");
        String local = isVpn ? prefs.getString(tag+"-lan", null) : base;
        String remote = isVpn ? base : prefs.getString(tag+"-vpn", null);
        String result = null;
        if (wifi != null && local != null && probe.verify(new URL(local))) result = local;
        if (result == null && wifi != null && "http".equals(url.getProtocol())) {
            try { result = probe.find(wifi, cm); } catch (IOException ignored) {}
        }
        if (result == null && tunneled && remote != null && probe.verify(new URL(remote))) result = remote;
        if (result == null && wifi == null && !isVpn && remote == null && probe.verify(url)) result = base;
        if (!active.equals(cm.getActiveNetwork())) throw new IOException();
        if (result != null) {
            android.content.SharedPreferences.Editor editor = prefs.edit();
            if (!result.startsWith("http://100.")) editor.putString(tag+"-lan",result);
            if (probe.vpn != null) editor.putString(tag+"-vpn",probe.vpn);
            editor.apply();
        }
        network = active;
        lastWifi = wifi;
        pairing = id;
        previous = base;
        cached = result;
        until = SystemClock.elapsedRealtime() + (result == null ? 4000 : 20000);
        if (result == null) throw new IOException();
        return result;
    }
}
