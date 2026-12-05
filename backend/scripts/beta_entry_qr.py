"""Generate a public entry QR locally. Never include invitation or auth tokens."""
from pathlib import Path
import argparse
import sys

try:
    from .public_site import public_origin
except ImportError:
    from public_site import public_origin


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--origin", required=True, type=public_origin, help="Public HTTPS site origin")
    parser.add_argument("--qrcode-library", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    sys.path.insert(0, str(args.qrcode_library.resolve()))
    import qrcode
    qr = qrcode.QRCode(error_correction=qrcode.constants.ERROR_CORRECT_M,
                       box_size=16, border=4)
    entry = args.origin + "/"
    qr.add_data(entry)
    qr.make(fit=True)
    image = qr.make_image(fill_color="black", back_color="white")
    with args.output.open("xb") as stream:
        image.save(stream, format="PNG")
    print(f"Public entry only: {entry}; QR saved to {args.output.resolve()}")


if __name__ == "__main__":
    main()
