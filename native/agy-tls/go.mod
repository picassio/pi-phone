module agy-tls

// Go 1.28's ClientHello, as agy 1.5.30's (PP-655): its GREASE encrypted_client_hello is on only for a module of go 1.28 or
// later. scripts/build-agy-tls.sh builds it with the Go of scripts/go-for-agy-tls.sh.
go 1.28

require (
	golang.org/x/net v0.63.0 // indirect
	golang.org/x/text v0.44.0 // indirect
)
