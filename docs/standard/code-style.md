# Code style

Google Go style + gofmt. Packages named by domain noun. Exported
identifiers documented. Errors wrapped: fmt.Errorf("start profile: %w", err).
Context propagated in request paths. No global mutable state outside
explicit service structs.
