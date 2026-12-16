use super::*;

// A minimal sfnt with a single 'name' table. Collection offsets are absolute.
fn face(start: usize, names: &[&str]) -> Vec<u8> {
    let mut table = vec![0, 0];
    table.extend_from_slice(&(names.len() as u16).to_be_bytes());
    table.extend_from_slice(&((6 + 12 * names.len()) as u16).to_be_bytes());
    let mut strings = Vec::new();
    for name in names {
        let data = name
            .encode_utf16()
            .flat_map(u16::to_be_bytes)
            .collect::<Vec<_>>();
        for field in [3u16, 1, 0x0409, 5, data.len() as u16, strings.len() as u16] {
            table.extend_from_slice(&field.to_be_bytes());
        }
        strings.extend_from_slice(&data);
    }
    table.extend_from_slice(&strings);
    let mut bytes = b"OTTO\x00\x01\x00\x10\x00\x00\x00\x00name\x00\x00\x00\x00".to_vec();
    bytes.extend_from_slice(&((start + 28) as u32).to_be_bytes());
    bytes.extend_from_slice(&(table.len() as u32).to_be_bytes());
    bytes.extend_from_slice(&table);
    bytes
}

#[test]
fn only_an_unambiguous_numeric_version_is_retained() {
    let mut budget = 100;
    for name in [
        "Version 1.20; vendor",
        "VERSION 1.20",
        "Version 1.20 build 86",
    ] {
        assert_eq!(
            face_version(&face(0, &[name]), 0, &mut budget).as_deref(),
            Some("1.20")
        );
    }
    for name in [
        "Version1.2",
        "Version 2.3-beta",
        "Private 1.02",
        "Version ..",
        "Version 1",
    ] {
        assert_eq!(face_version(&face(0, &[name]), 0, &mut budget), None);
    }
    let mixed = face(0, &["Version 1.2", "Version 1.3"]);
    assert_eq!(face_version(&mixed, 0, &mut budget), None);
    let mut wrong_name = face(0, &["Version 1.2"]);
    wrong_name[41] = 4; // Font name rather than the version field.
    assert_eq!(face_version(&wrong_name, 0, &mut budget), None);
}

#[test]
fn collection_preserves_face_order_and_bounds_repeated_table_work() {
    let first = face(20, &["Version 1.10"]);
    let second = face(20 + first.len(), &["Version 2.7.4"]);
    let mut collection = b"ttcf\x00\x01\x00\x00\x00\x00\x00\x02".to_vec();
    collection.extend_from_slice(&20u32.to_be_bytes());
    collection.extend_from_slice(&((20 + first.len()) as u32).to_be_bytes());
    collection.extend(first);
    collection.extend(second);
    let mut budget = 2;
    assert_eq!(
        open_type(&collection, &mut budget),
        Some(vec![Some("1.10".into()), Some("2.7.4".into())])
    );
    assert_eq!(budget, 0);
    assert_eq!(open_type(&collection, &mut budget), Some(vec![None, None]));
    collection[5] = 3;
    assert_eq!(open_type(&collection, &mut budget), None);
    collection[5] = 1;
    collection[11] = 129;
    assert_eq!(open_type(&collection, &mut budget), None);
}

#[test]
fn truncated_or_invalid_font_data_never_fabricates_a_version() {
    let mut budget = 4096;
    let mut data = face(0, &["Version 9.7"]);
    for end in 0..data.len() {
        assert_eq!(face_version(&data[..end], 0, &mut budget), None);
    }
    data[46..48].copy_from_slice(&0xd800u16.to_be_bytes());
    assert_eq!(face_version(&data, 0, &mut budget), None);
    data[20..24].copy_from_slice(&u32::MAX.to_be_bytes());
    assert_eq!(face_version(&data, 0, &mut budget), None);
    let mut name_table = face(0, &["Version 1.2"]);
    name_table[29] = 1; // No room for the required format-one language tag count.
    assert_eq!(face_version(&name_table, 0, &mut budget), None);
    assert_eq!(open_type(b"ttcf", &mut budget), None);
}
