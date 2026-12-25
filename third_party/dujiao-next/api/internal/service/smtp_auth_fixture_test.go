package service

import (
	"bufio"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"fmt"
	"math/big"
	"net"
	"strconv"
	"strings"
	"testing"
	"time"
)

// The default SMTP capability test uses a disposable loopback server, no
// credentials, DNS, external services or email delivery. It requires real
// STARTTLS and advertises AUTH only after successfully upgrading TLS.
func startSMTPAuthFixture(t *testing.T) (string, int, *tls.Config, <-chan error) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	template := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		NotBefore:    now.Add(-time.Hour), NotAfter: now.Add(time.Hour),
		IPAddresses: []net.IP{net.ParseIP("127.0.0.1")},
		KeyUsage:    x509.KeyUsageDigitalSignature | x509.KeyUsageCertSign,
		ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		IsCA:        true, BasicConstraintsValid: true,
	}
	der, err := x509.CreateCertificate(rand.Reader, template, template, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	cert, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatal(err)
	}
	pool := x509.NewCertPool()
	pool.AddCert(cert)
	serverTLS := &tls.Config{Certificates: []tls.Certificate{{Certificate: [][]byte{der}, PrivateKey: key}}, MinVersion: tls.VersionTLS12}
	clientTLS := &tls.Config{ServerName: "127.0.0.1", RootCAs: pool, MinVersion: tls.VersionTLS12}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	host, rawPort, err := net.SplitHostPort(listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	port, err := strconv.Atoi(rawPort)
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() {
		conn, err := listener.Accept()
		if err != nil {
			done <- err
			return
		}
		defer conn.Close()
		_ = conn.SetDeadline(time.Now().Add(8 * time.Second))
		done <- serveSMTPAuthFixture(conn, serverTLS)
	}()
	return host, port, clientTLS, done
}

func serveSMTPAuthFixture(conn net.Conn, serverTLS *tls.Config) error {
	if _, err := fmt.Fprint(conn, "220 synthetic.smtp.invalid ESMTP fixture\r\n"); err != nil {
		return err
	}
	reader := bufio.NewReader(conn)
	upgraded, helo := false, false
	for {
		line, err := reader.ReadString('\n')
		if err != nil {
			return err
		}
		switch {
		case strings.HasPrefix(line, "EHLO "):
			helo = true
			if upgraded {
				_, err = fmt.Fprint(conn, "250-synthetic.smtp.invalid\r\n250-AUTH PLAIN LOGIN\r\n250 HELP\r\n")
			} else {
				_, err = fmt.Fprint(conn, "250-synthetic.smtp.invalid\r\n250 STARTTLS\r\n")
			}
		case line == "STARTTLS\r\n" && helo && !upgraded:
			if _, err = fmt.Fprint(conn, "220 Ready to start TLS\r\n"); err != nil {
				return err
			}
			wrapped := tls.Server(conn, serverTLS)
			if err = wrapped.Handshake(); err != nil {
				return err
			}
			conn = wrapped
			reader = bufio.NewReader(conn)
			upgraded, helo = true, false
		case line == "QUIT\r\n" && upgraded && helo:
			_, err = fmt.Fprint(conn, "221 closing\r\n")
			return err
		default:
			return fmt.Errorf("unexpected SMTP fixture protocol state (TLS=%v EHLO=%v)", upgraded, helo)
		}
		if err != nil {
			return err
		}
	}
}
