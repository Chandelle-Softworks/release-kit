import com.android.apksig.ApkSigner;
import com.android.apksig.ApkVerifier;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.security.*;
import java.security.cert.X509Certificate;
import java.util.*;

/**
 * sign IN OUT CERTIFICATE | fingerprint | verify APK CERTIFICATE
 * The keystore (base64) and its password arrive as two lines on standard input and stay in memory.
 * Signs only with the key the app names, and only hands over an APK that verifies with it.
 */
public class Sign {
    public static void main(String[] a) throws Exception {
        if (a[0].equals("verify")) { if (!signedWith(new File(a[1]), a[2])) stop("Not signed with this app's key."); return; }
        BufferedReader in = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        String key = in.readLine(), word = in.readLine();
        if (key == null || word == null) stop("No key came in.");
        KeyStore store = KeyStore.getInstance("PKCS12");
        try { store.load(new ByteArrayInputStream(Base64.getDecoder().decode(key)), word.toCharArray()); }
        catch (IllegalArgumentException e) { stop("That is not a signing key."); }
        catch (IOException e) { stop(e.getCause() instanceof UnrecoverableKeyException ? "The password does not fit this key." : "That is not a signing key."); }
        String alias = null;
        for (String s : Collections.list(store.aliases())) if (store.isKeyEntry(s)) { if (alias != null) stop("There is more than one key in there."); alias = s; }
        if (alias == null) stop("There is no key in there.");
        X509Certificate cert = (X509Certificate) store.getCertificate(alias);
        if (a[0].equals("fingerprint")) { System.out.println(print(cert)); return; }

        File from = new File(a[1]), to = new File(a[2]);
        if (!print(cert).equals(a[3])) stop("This is not the app's permanent key, so nothing was signed.");
        PrivateKey secret = (PrivateKey) store.getKey(alias, word.toCharArray());
        File part = new File(to.getPath() + ".part");
        try {
            new ApkSigner.Builder(List.of(new ApkSigner.SignerConfig.Builder(alias, secret, List.of(cert)).build())).setInputApk(from).setOutputApk(part).build().sign();
            if (!signedWith(part, a[3])) stop("The signed app did not check out, so it was thrown away.");
            java.nio.file.Files.move(part.toPath(), to.toPath(), java.nio.file.StandardCopyOption.REPLACE_EXISTING);
        } finally { part.delete(); }
    }

    static boolean signedWith(File apk, String certificate) throws Exception {
        ApkVerifier.Result v = new ApkVerifier.Builder(apk).build().verify();
        return v.isVerified() && v.getSignerCertificates().size() == 1 && print(v.getSignerCertificates().get(0)).equals(certificate);
    }

    static String print(X509Certificate c) throws Exception { return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(c.getEncoded())); }

    static void stop(String why) { System.out.println(why); System.exit(2); }
}
