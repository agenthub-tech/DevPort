#!/bin/sh
case "$1" in
  *Username*|*username*) printf '%s\n' "$DEVPORT_GIT_USER" ;;
  *Password*|*password*) printf '%s\n' "$DEVPORT_GIT_PASSWORD" ;;
  *) exit 1 ;;
esac
