"""Asks for the intervals.icu key and the Garmin login. Run it again to change them."""

import json
from getpass import getpass

from server import CONFIG_FILE, DATA_DIR, GARMIN_TOKENS, HelperError, intervals, load_config


def yes(question):
    return input(f"{question} (y/n) ").strip().lower() in {"y", "yes", "j", "ja"}


def setup_intervals(config):
    print("\nintervals.icu: open Settings, scroll to Developer Settings, copy the API key.")
    while True:
        key = getpass("API key (stays hidden, Enter to skip): ").strip()
        if not key:
            return
        try:
            athlete = intervals("GET", "", key=key)
        except HelperError as error:
            print(error)
            continue
        config["intervals_key"] = key
        print(f"Connected as {athlete.get('name', 'you')}.")
        return


def setup_garmin():
    print("\nGarmin: the password is used once and not saved, only the login token is.")
    while True:
        email = input("Email (Enter to skip): ").strip()
        if not email:
            return
        try:
            from garminconnect import Garmin

            garmin = Garmin(
                email,
                getpass("Password (stays hidden): "),
                prompt_mfa=lambda: input("Code Garmin just sent you: ").strip(),
            )
            garmin.login()
            GARMIN_TOKENS.mkdir(parents=True, exist_ok=True)
            garmin.client.dump(str(GARMIN_TOKENS))
        except Exception as error:  # unofficial library, anything can break
            print(f"Garmin login failed: {error}")
            continue
        print("Garmin connected.")
        return


def choose_uploads(has_intervals, has_garmin):
    if has_garmin and has_intervals:
        print("\nIf Garmin Connect already sends rides to intervals.icu, uploading to both")
        print("could give you every ride twice.")
        if yes("Is Garmin Connect linked to intervals.icu?"):
            return ["garmin"]
        return ["intervals", "garmin"]
    if has_garmin:
        return ["garmin"]
    return ["intervals"] if has_intervals else []


def main():
    DATA_DIR.mkdir(mode=0o700, parents=True, exist_ok=True)
    config = load_config()
    if not config.get("intervals_key") or yes("Change the intervals.icu key?"):
        setup_intervals(config)
    if not GARMIN_TOKENS.exists() or yes("Log in to Garmin again?"):
        setup_garmin()
    config["auto_upload"] = choose_uploads(
        bool(config.get("intervals_key")), GARMIN_TOKENS.exists()
    )
    CONFIG_FILE.write_text(json.dumps(config, indent=2), encoding="utf-8")
    CONFIG_FILE.chmod(0o600)
    print("\nRides upload to:", ", ".join(config["auto_upload"]) or "nowhere, only this PC")
    print("Setup done. Start riding with start.bat.")


if __name__ == "__main__":
    main()
