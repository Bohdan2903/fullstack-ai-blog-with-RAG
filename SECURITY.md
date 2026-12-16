# Security policy

## Reporting a vulnerability

Please do not open a public issue for a security problem.

Report it privately through GitHub: the repository's **Security** tab → **Report a vulnerability**
([direct link](https://github.com/Bohdan2903/fullstack-ai-blog-with-RAG/security/advisories/new)). Only the
maintainer sees the report.

Please include:

- what is affected (an API route, a page of the client, the deploy setup);
- steps to reproduce, or a proof of concept;
- the impact you expect.

You can expect a first answer within a week. Once a fix is deployed, the advisory is published with
credit to you, unless you prefer otherwise.

## Scope

- The code in this repository and the live demo at https://bohdan29-blog.duckdns.org.
- The demo uses a free-tier AI quota and a small server. Please do not run load tests, automated
  scanners or bulk sign-ups against it: they take the demo down for everyone. Test on a local copy
  instead (see README.md).
- Reports about third-party services (MongoDB Atlas, Neon, Google, AWS) belong with those vendors.

## Supported versions

Only the latest commit on `master`, which is what the demo runs.
