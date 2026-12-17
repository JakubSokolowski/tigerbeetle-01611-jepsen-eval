FROM ghcr.io/tigerbeetle/tigerbeetle:0.16.11 AS tb

FROM alpine:3.21
COPY --from=tb /tigerbeetle /usr/local/bin/tigerbeetle
COPY entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh && mkdir -p /var/lib/tigerbeetle
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
