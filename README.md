<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/qoder-banner-white.png" />
  <img src="assets/qoder-banner.png" alt="Qoder" width="320" />
</picture>

# pi-qoder

**Your Qoder subscription**, inside Pi.

[npm](https://www.npmjs.com/package/pi-qoder) ·
[GitHub](https://github.com/sting-lon/pi-qoder) ·
[Issues](https://github.com/sting-lon/pi-qoder/issues)

</div>

<br />

## Install

```bashi
pi install npm:pi-qoder
```

## Login

```text
/login qoder
```

## Models

Run `/model` and pick a `qoder/*` entry.

| Key             | Name            | Context | Reasoning |
| --------------- | --------------- | ------- | --------- |
| `auto`          | Auto            | 200K    | no        |
| `dfmodel`       | DeepSeek-Flash  | 1M      | yes       |
| `dmodel`        | DeepSeek-V4-Pro | 1M      | yes       |
| `qmodel_38max`  | Qwen3.8-Max     | 180K    | yes       |
| `gmodel_latest` | GLM-5.4         | 180K    | yes       |
| `ultimate`      | Ultimate        | 1M      | yes       |

## Uninstall

```bash
pi remove npm:pi-qoder
```

## License

[MIT](LICENSE)

