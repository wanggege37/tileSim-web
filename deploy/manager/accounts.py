"""Create high entropy operator credentials locally and transmit only salted hashes via SSH."""
from pathlib import Path
import os,json,secrets,hashlib,subprocess
from relay import HOST,DIR,SSH


def provision():
    directory=Path(os.environ["LOCALAPPDATA"])/"TileSim"/"DeploymentAccess"
    directory.mkdir(exist_ok=True,parents=True)
    identity=subprocess.check_output(["whoami.exe"],text=True).strip()
    subprocess.run(["icacls.exe",str(directory),"/inheritance:r","/grant:r",identity+":(OI)(CI)F"],check=True)
    credentials=directory/"accounts.txt"
    hashes={}
    with credentials.open("x",encoding="utf-8-sig") as file:
        file.write("TileSim  https://10.26.65.251:5176/\n")
        for user in ["admin","viewer"]:
            salt=secrets.token_bytes(16)
            password=secrets.token_urlsafe(27)
            hashes[user]={"salt":salt.hex(),"hash":hashlib.pbkdf2_hmac("sha256",password.encode(),salt,600000).hex()}
            file.write(f"{user}    {password}\n")
    subprocess.run(["ssh.exe",*SSH,HOST,f"cd {DIR} && umask 077 && set -C && cat > accounts.json"],
                   input=json.dumps(hashes).encode(),check=True)
    subprocess.run(["scp.exe",*SSH,HOST+":"+DIR+"/tls.crt",str(directory/"tilesim-manager.crt")],check=True)
    print(credentials)


if __name__=="__main__":
    provision()
