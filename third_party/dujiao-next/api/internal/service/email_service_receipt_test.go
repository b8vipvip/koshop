package service

import (
	"bufio"
	"fmt"
	"net"
	"strings"
	"testing"
	"time"
)

func syntheticSMTPReceiptServer(conn net.Conn, accept bool) error {
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(2*time.Second))
	reader:=bufio.NewReader(conn)
	write:=func(s string)error{_,err:=fmt.Fprint(conn,s);return err}
	if err:=write("220 synthetic SMTP\r\n");err!=nil{return err}
	for _,step:=range []struct{prefix,reply string}{
		{"EHLO ","250 synthetic\r\n"},
		{"MAIL FROM:","250 sender accepted\r\n"},
		{"RCPT TO:","250 recipient accepted\r\n"},
		{"DATA","354 send body\r\n"},
	}{
		line,err:=reader.ReadString('\n');if err!=nil{return err}
		if !strings.HasPrefix(line,step.prefix){return fmt.Errorf("unexpected synthetic command")}
		if err:=write(step.reply);err!=nil{return err}
	}
	for {
		line,err:=reader.ReadString('\n');if err!=nil{return err}
		if line==".\r\n"{break}
	}
	if accept {
		// Close after the remote acceptance, before QUIT can succeed.
		return write("250 synthetic queued\r\n")
	}
	return write("451 synthetic delivery rejected\r\n")
}

func TestSMTPDataAcceptanceIsNotRetriedWhenQuitFails(t *testing.T) {
	for _,accept:=range []bool{true,false}{
		conn,server:=net.Pipe()
		serverResult:=make(chan error,1)
		go func(accept bool){serverResult<-syntheticSMTPReceiptServer(server,accept)}(accept)
		client,err:=openBoundedSMTP(conn,"synthetic.example.invalid",false,time.Now().Add(2*time.Second))
		if err!=nil{t.Fatal(err)}
		sendErr:=sendSMTPData(client,"synthetic.example.invalid","synthetic-address","sender@example.invalid",[]string{"recipient@example.invalid"},[]byte("Subject: synthetic\r\n\r\nbody\r\n"))
		_ = client.Close()
		if err:=<-serverResult;err!=nil{t.Fatal(err)}
		if accept && sendErr!=nil{t.Fatalf("accepted DATA incorrectly reported failure: %v",sendErr)}
		if !accept && sendErr==nil{t.Fatal("rejected DATA incorrectly reported success")}
	}
}
