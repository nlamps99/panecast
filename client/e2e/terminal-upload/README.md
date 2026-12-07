# Sending any file from the phone

Run `node client/e2e/terminal-upload/fixture.mjs` (loopback broker on 4490).
Its computer takes chunked uploads with the real relay's `file.upload` and
saves them in a temporary `uploads` folder. The fixture writes the file the
phone is to send, `上传测试.bin` (5 MiB and 123 bytes, which is two 4 MiB
chunks), to `/private/tmp/panecast-upload-fixture/`.

Before the test, copy that file into the simulator's 「我的 iPhone」. That is the
`File Provider Storage` folder of the shared app group whose container
metadata says `group.com.apple.FileProvider.LocalStorage`:

```
~/Library/Developer/CoreSimulator/Devices/<device>/data/Containers/Shared/AppGroup/<group>/File Provider Storage/
```

Generate this XcodeGen project under a canonical `/private/tmp/` path. Then run
`PanecastUploadUITests` with the current app installed and no saved pairing.

The test runs these steps:

1. Opens 📎. The menu must offer 从相册选择, 拍照 and 选择文件.
2. Picks the file through 浏览 → 我的 iPhone.
3. Waits for the fixture's verdict on the terminal screen: 「收到 上传测试.bin：内容一致」. The fixture compares the saved bytes with the original.
4. Checks that the saved path is in the input box.

The fixture prints every chunk (`offset … done`) and both SHA-256 sums.
